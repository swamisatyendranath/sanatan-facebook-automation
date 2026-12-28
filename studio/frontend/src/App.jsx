import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import VoiceoverStudio from "./VoiceoverStudio.jsx";
import SoundEffectsPanel from "./SoundEffectsPanel.jsx";
import SongsStudio from "./SongsStudio.jsx";
import VisualAnimationStudio from "./VisualAnimationStudio.jsx";
import AddCaptionStudio from "./AddCaptionStudio.jsx";
import {
  buildTimedSentenceCues,
  drawSingleLineCaption,
  findActiveCaptionCue,
} from "./captionRenderer.js";
import {
  CANVA_DESIGN_PRESETS,
  CanvaImportModal,
  CanvaProBar,
  autoCreateCanvaThumbnail,
  buildCanvaLoginUrl,
  consumeCanvaCallbackParams,
  fetchCanvaStatusWithAuth,
  sendAssetToCanvaEditor,
} from "./CanvaProStudio.jsx";
import {
  MODEL_CACHE_VERSIONS,
  getEnhancedPromptFromCache,
  resolveModelCacheVersion,
  saveEnhancedPromptToCache,
} from "./promptCache.js";
import {
  CAMERA_MOTION_OPTIONS,
  IMAGE_MODEL_CHOICES,
  IMAGE_STYLE_PRESETS,
  PROJECT_VOICE_OPTIONS,
  VIDEO_ENGINE_CHOICES,
  buildDescriptiveFileName,
  clearStudioAccessToken,
  createRequestTimeoutSignal,
  exportMediaFile,
  formatApiError,
  getPartKey,
  getPartLabel,
  getStudioAccessToken,
  isPhotorealisticStyle,
  lookupBySceneKey,
  mediaFileStamp,
  normalizePartLabel,
  normalizeSceneKey,
  resizeImageDataUrl,
  safeParseJson,
  setStudioAccessToken,
  studioFetch,
  studioFetchBlobUrl,
  submitAndPollAnimationJob,
  submitAndPollChainedAnimationJob,
  unicodeSafeSlug,
} from "./studioApi.js";
import {
  ArrowLeft, AudioLines, Captions, ChevronDown, Clapperboard, Cloud, CloudOff, Film, FolderOpen, Image, Layers3,
  LoaderCircle, Plus, RefreshCw, RotateCcw, Save, Sparkles, WandSparkles, Youtube, Smartphone, Mic2,
  CheckCircle2, AlertCircle, Clock3, Settings2, Menu, X, Copy, Download, Check, Trash2, Music2, ZoomIn, ExternalLink, Palette
} from "lucide-react";

const RemotionTimelinePreview = lazy(() => import("./overlays/RemotionTimelinePreview.jsx"));

function parseFasterWhisperTimestamps(rawJson) {
  const parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
  const sourceList = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.words)
      ? parsed.words
      : Array.isArray(parsed?.clips)
        ? parsed.clips.flatMap((c) => (Array.isArray(c?.word_timestamps) ? c.word_timestamps : []))
        : [];
  return sourceList
    .map((item) => ({
      start: Number(item?.start),
      end: Number(item?.end),
      text: String(item?.text ?? item?.word ?? "").trim(),
      ...(item?.part_label ? { part_label: String(item.part_label) } : {}),
      ...(item?.scene_number != null ? { scene_number: Number(item.scene_number) } : {}),
    }))
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start && w.text);
}

function parseHyperframesClipList(rawText) {
  return Array.from(
    new Set(
      String(rawText || "")
        .split(/[,\s;]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    ),
  );
}

const MAX_STORY_DURATION_SEC = 300;
const CLIENT_WASM_MAX_SECONDS = 45;
const DEFAULT_VIDEO_NEGATIVE_PROMPT =
  "extra limbs, extra arms, extra fingers, fused fingers, duplicate characters, double characters, split screen, split panel, collage, cropped head, cropped feet, morphing faces, distorted face, watermark, text overlay";

function sortScenesByIndex(scenes) {
  if (!Array.isArray(scenes)) return [];
  return [...scenes].sort((a, b) => {
    const na = Number(a?.scene_number ?? a?.clip_index ?? 0);
    const nb = Number(b?.scene_number ?? b?.clip_index ?? 0);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return 0;
  });
}

function isValidMediaDataOrUrl(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "undefined" || trimmed === "null") return false;
  if (/^(https?:\/\/|blob:)\S+$/i.test(trimmed)) return true;
  const match = trimmed.match(/^data:(audio|video)\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=\r\n]+)$/);
  return Boolean(match && match[2].replace(/\s+/g, "").length >= 64);
}

function isClipComplete(clip, expectedPartCount = 1) {
  if (!clip || !isValidMediaDataOrUrl(clip.dataUrl)) return false;
  if (clip.metadata?.partial) return false;
  const requiredParts = Math.max(1, Number(expectedPartCount) || Number(clip.metadata?.expected_part_count) || 1);
  if (requiredParts > 1 && Array.isArray(clip.metadata?.sub_clips)) {
    const validSubs = clip.metadata.sub_clips.filter(s => isValidMediaDataOrUrl(s?.dataUrl)).length;
    if (validSubs < requiredParts) return false;
  }
  return true;
}

function getClipCompletedPartCount(clip) {
  if (!clip) return 0;
  if (Array.isArray(clip.metadata?.sub_clips) && clip.metadata.sub_clips.length) {
    return clip.metadata.sub_clips.filter(s => isValidMediaDataOrUrl(s?.dataUrl)).length;
  }
  return isValidMediaDataOrUrl(clip.dataUrl) ? 1 : 0;
}

function safeSlugFilename(title, prefix = "FullStory", ext = "mp4") {
  const base = String(title || "sanatan-story")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "sanatan-story";
  const cleanPrefix = String(prefix || "fullstory").toLowerCase().replace(/[^a-z0-9-]+/g, "") || "story";
  const cleanExt = String(ext || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
  const stamp = new Date().toISOString().slice(0, 10);
  return `${cleanPrefix}-${base}-${stamp}.${cleanExt}`;
}

function detectSceneSfxCues(scene) {
  const hay = [
    scene?.sound_design,
    scene?.visual_prompt,
    scene?.animation_prompt,
    scene?.motion_prompt,
    scene?.title,
    scene?.dialogue_hindi,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const cues = [];
  if (/(lightning|thunder|bijli|storm|बिजली|गर्जना|तूफ़ान)/.test(hay)) cues.push("lightning");
  if (/(clash|impact|sword|trishul|trident|gada|mace|arrow|dhanush|weapon|strike|blast|युद्ध|प्रहार|त्रिशूल|गदा|धनुष)/.test(hay)) cues.push("impact");
  if (/(whoosh|wind|dash|fly|zoom|swoop|rush|leap|air|हवा|तेज|उड़ान)/.test(hay)) cues.push("whoosh");
  if (/(chime|bell|shankh|conch|ghanti|divine|mantra|om|aarti|halo|glow|blessing|शंख|घंटी|मंत्र|ॐ|दिव्य|आरती)/.test(hay)) cues.push("divine_chime");
  return Array.from(new Set(cues));
}

function computeVoSubClipPlan(voDurSec, fallbackSceneDur = 5, maxClipSec = 5.5, sceneNum = 1) {
  const vo = Number(voDurSec) || 0;
  const fallback = Math.max(2, Number(fallbackSceneDur) || 5);
  const effectiveDurSec = vo > 0 ? vo : fallback;
  let clipCount = 1;
  if (effectiveDurSec > 5.0 && effectiveDurSec <= 11.0) {
    clipCount = 2;
  } else if (effectiveDurSec > 11.0) {
    clipCount = Math.ceil(effectiveDurSec / 5.0);
  }
  const hardCap = Math.min(6.0, Math.max(5.0, maxClipSec));
  const rawPer = effectiveDurSec / clipCount;
  // Round UP to 0.1s so total animated length is always >= vo_sec
  const perClipSec = Math.max(2.0, Math.min(hardCap, Math.ceil(rawPer * 10) / 10));
  const clipDurations = Array.from({ length: clipCount }, () => perClipSec);
  const normSceneNum = normalizeSceneKey(sceneNum) || "1";
  const partLabels = clipCount > 1
    ? Array.from({ length: clipCount }, (_, i) => getPartLabel(normSceneNum, i, clipCount))
    : [normSceneNum];
  const totalAnimSec = Number(clipDurations.reduce((acc, d) => acc + d, 0).toFixed(1));
  return {
    hasVo: vo > 0,
    voDurSec: Number(vo.toFixed(1)),
    effectiveDurSec: Number(effectiveDurSec.toFixed(1)),
    totalAnimSec,
    clipCount,
    perClipSec,
    clipDurations,
    partLabels,
    isSplit: clipCount > 1,
    badgeText: clipCount > 1
      ? `${effectiveDurSec.toFixed(1)}s ${vo > 0 ? "VO" : "scene"} → ${partLabels.map((lbl, i) => `${lbl} ${clipDurations[i].toFixed(1)}s`).join(" + ")}`
      : `${effectiveDurSec.toFixed(1)}s ${vo > 0 ? "VO" : "scene"} → 1 × ${perClipSec.toFixed(1)}s clip`,
  };
}

function computeProjectSeed(projectId) {
  const s = String(projectId || "sanatan-default");
  let hash = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (Math.abs(hash) % 2_147_000_000) + 1;
}

function buildPartWiseBeats(scene, splitPlan, aspectRatioOverride = null) {
  const rawNarration = String(scene?.dialogue_hindi ?? scene?.narration ?? "").trim();
  const baseMotion = String(scene?.animation_prompt || scene?.motion_prompt || "subtle devotional camera push-in").trim();
  const words = rawNarration ? rawNarration.split(/\s+/).filter(Boolean) : [];
  const count = splitPlan.clipCount;
  const ratioLabel = String(aspectRatioOverride || scene?.aspect_ratio || "9:16").trim() || "9:16";
  const anatomyLock = `strict consistent anatomy with exactly two arms and five fingers per hand, uncropped ${ratioLabel} headroom and full-frame balance`;

  const partNarrations = [];
  const partMotionPrompts = [];

  for (let i = 0; i < count; i += 1) {
    const startW = Math.floor((i * words.length) / count);
    const endW = Math.floor(((i + 1) * words.length) / count);
    const slice = words.slice(startW, endW).join(" ");
    partNarrations.push(slice);

    if (count === 1) {
      partMotionPrompts.push(`${baseMotion}. ${anatomyLock}.`);
    } else if (i === 0) {
      partMotionPrompts.push(`${baseMotion}. Beat ${splitPlan.partLabels[i]} (opening): establish calm natural stance, gentle breathing, subtle eye contact, smooth forward parallax${slice ? ` matching spoken beat` : ""}. ${anatomyLock}.`);
    } else if (i === count - 1) {
      partMotionPrompts.push(`${baseMotion}. Beat ${splitPlan.partLabels[i]} (closing continuation from previous final frame): serene emotional follow-through, gentle robe/hair drift, soft radiant light shift, reverent slow settle. ${anatomyLock}.`);
    } else {
      partMotionPrompts.push(`${baseMotion}. Beat ${splitPlan.partLabels[i]} (middle continuation from previous final frame): smooth expressive mudra/gesture progression, drifting ambient particles, continuous forward camera motion. ${anatomyLock}.`);
    }
  }

  return { partNarrations, partMotionPrompts };
}

async function measureAudioDataUrlDurationSec(dataUrl) {
  if (!dataUrl) return 0;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (AudioCtx) {
    let ctx;
    try {
      ctx = new AudioCtx();
      const buf = await (await fetch(dataUrl)).arrayBuffer();
      const decoded = await ctx.decodeAudioData(buf);
      if (Number.isFinite(decoded?.duration) && decoded.duration > 0) {
        return Number(decoded.duration.toFixed(2));
      }
    } catch {
      // fall through to <audio> metadata probe
    } finally {
      if (ctx) {
        try { await ctx.close(); } catch {}
      }
    }
  }
  return new Promise(resolve => {
    const audio = document.createElement("audio");
    audio.preload = "metadata";
    const timer = window.setTimeout(() => resolve(0), 6000);
    audio.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const d = Number.isFinite(audio.duration) && audio.duration > 0 ? Number(audio.duration.toFixed(2)) : 0;
      audio.removeAttribute("src");
      resolve(d);
    };
    audio.onerror = () => {
      window.clearTimeout(timer);
      resolve(0);
    };
    audio.src = dataUrl;
  });
}

async function generateOutroCtaPngBlob(width, height, ctaText = "Like • Comment • Subscribe • Follow") {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const isVertical = height > width;
  const safeMarginX = Math.round(width * (isVertical ? 0.08 : 0.12));
  const barW = Math.max(220, width - safeMarginX * 2);
  const barH = Math.max(56, Math.min(116, Math.round(height * (isVertical ? 0.075 : 0.115))));
  const x0 = Math.round((width - barW) / 2);
  const bottomSafe = Math.round(height * (isVertical ? 0.11 : 0.08));
  const y0 = height - bottomSafe - barH;
  const r = Math.round(barH / 2);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x0 + r, y0);
  ctx.lineTo(x0 + barW - r, y0);
  ctx.quadraticCurveTo(x0 + barW, y0, x0 + barW, y0 + r);
  ctx.lineTo(x0 + barW, y0 + barH - r);
  ctx.quadraticCurveTo(x0 + barW, y0 + barH, x0 + barW - r, y0 + barH);
  ctx.lineTo(x0 + r, y0 + barH);
  ctx.quadraticCurveTo(x0, y0 + barH, x0, y0 + barH - r);
  ctx.lineTo(x0, y0 + r);
  ctx.quadraticCurveTo(x0, y0, x0 + r, y0);
  ctx.closePath();
  ctx.fillStyle = "rgba(14, 12, 10, 0.86)";
  ctx.fill();
  ctx.lineWidth = Math.max(2, Math.round(barH * 0.04));
  ctx.strokeStyle = "rgba(216, 180, 110, 0.96)";
  ctx.stroke();

  const label = String(ctaText || "Like • Comment • Subscribe • Follow").trim().slice(0, 64);
  let fontSize = Math.max(15, Math.round(barH * (isVertical ? 0.30 : 0.36)));
  ctx.font = `600 ${fontSize}px sans-serif`;
  while (fontSize > 12 && ctx.measureText(label).width > barW - 32) {
    fontSize -= 2;
    ctx.font = `600 ${fontSize}px sans-serif`;
  }
  ctx.fillStyle = "#f6e0a8";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, width / 2, y0 + barH / 2);
  ctx.restore();

  return new Promise(resolve => canvas.toBlob(blob => resolve(blob), "image/png"));
}

function formatRelativeUsageTime(isoString) {
  if (!isoString) return "Never";
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function formatCooldownCountdown(sec) {
  const s = Math.max(0, Number(sec || 0));
  if (s >= 3600) {
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  if (s >= 60) return `${Math.ceil(s / 60)}m`;
  return `${s}s`;
}

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

const initialForm = {
  title: "",
  topic: "",
  format: "reel",
  language: "Hindi",
  style: "Cinematic devotional documentary",
  duration: "60"
};

const IMAGE_DB = "sanatan-studio-media";
const IMAGE_STORE = "scene-images";
const AUDIO_STORE = "voiceovers";
const SCENE_AUDIO_STORE = "scene-audio";
const VIDEO_STORE = "scene-videos";
const SOUND_STORE = "sound-effects";
const SOUND_LIBRARY_STORE = "sound-library";
function downloadSlug(value, fallback = "sanatan-content") {
  return unicodeSafeSlug(value, fallback);
}
function downloadStamp() {
  return mediaFileStamp();
}
function openMediaDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IMAGE_DB, 6);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(IMAGE_STORE)) request.result.createObjectStore(IMAGE_STORE, { keyPath: "key" });
      if (!request.result.objectStoreNames.contains(AUDIO_STORE)) request.result.createObjectStore(AUDIO_STORE, { keyPath: "projectId" });
      if (!request.result.objectStoreNames.contains(SCENE_AUDIO_STORE)) request.result.createObjectStore(SCENE_AUDIO_STORE, { keyPath: "key" });
      if (!request.result.objectStoreNames.contains(VIDEO_STORE)) request.result.createObjectStore(VIDEO_STORE, { keyPath: "key" });
      if (!request.result.objectStoreNames.contains(SOUND_STORE)) request.result.createObjectStore(SOUND_STORE, { keyPath: "projectId" });
      if (!request.result.objectStoreNames.contains(SOUND_LIBRARY_STORE)) request.result.createObjectStore(SOUND_LIBRARY_STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function saveSceneAudio(projectId, sceneNumber, dataUrl, metadata = {}) {
  const db = await openMediaDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(SCENE_AUDIO_STORE, "readwrite");
    tx.objectStore(SCENE_AUDIO_STORE).put({ key: projectId + ":" + sceneNumber, projectId, sceneNumber, dataUrl, metadata });
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
  db.close();
}
async function loadProjectSceneAudios(projectId) {
  const db = await openMediaDB();
  const rows = await new Promise((resolve, reject) => {
    const req = db.transaction(SCENE_AUDIO_STORE, "readonly").objectStore(SCENE_AUDIO_STORE).getAll();
    req.onsuccess = () => resolve(req.result.filter(row => row.projectId === projectId));
    req.onerror = () => reject(req.error);
  });
  db.close();
  return Object.fromEntries(rows.map(row => [String(row.sceneNumber), row]));
}
function isValidImageDataUrl(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("undefined") || trimmed.includes("null")) return false;
  if (/^https?:\/\/\S+$/i.test(trimmed)) return true;
  const match = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\r\n]+)$/);
  return Boolean(match && match[2].replace(/\s+/g, "").length >= 128);
}

function validateAndBuildImageDataUrl(data, contextLabel = "Image generation") {
  let raw = String(data?.image_data || "").trim();
  if (!raw || raw === "undefined" || raw === "null") {
    throw new Error(`${contextLabel} returned an empty image payload.`);
  }
  if (/^https?:\/\//i.test(raw)) return raw;
  let mime = String(data?.mime_type || "").trim();
  const dataPrefix = raw.match(/^data:([^;]+);base64,(.+)$/i);
  if (dataPrefix) {
    mime = dataPrefix[1].trim();
    raw = dataPrefix[2].trim();
  }
  const cleanB64 = raw.replace(/\s+/g, "");
  if (cleanB64.length < 128) {
    throw new Error(`${contextLabel} returned an incomplete image payload.`);
  }
  if (!mime || !mime.startsWith("image/")) {
    mime = cleanB64.startsWith("/9j/") ? "image/jpeg" : cleanB64.startsWith("UklGR") ? "image/webp" : "image/png";
  }
  const url = `data:${mime};base64,${cleanB64}`;
  if (!isValidImageDataUrl(url)) {
    throw new Error(`${contextLabel} returned an invalid image data URL.`);
  }
  return url;
}

function verifyImageLoads(src, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    if (!isValidImageDataUrl(src)) {
      reject(new Error("Invalid image URL received."));
      return;
    }
    const img = new window.Image();
    const timer = window.setTimeout(() => {
      reject(new Error("Image decoding timed out."));
    }, timeoutMs);
    img.onload = () => {
      window.clearTimeout(timer);
      if ((img.naturalWidth || 0) > 0 && (img.naturalHeight || 0) > 0) {
        resolve(src);
      } else {
        reject(new Error("Decoded image has zero dimensions."));
      }
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("Generated image could not be decoded by the browser."));
    };
    img.src = src;
  });
}

async function saveSceneImage(projectId, sceneNumber, dataUrl) {
  if (!isValidImageDataUrl(dataUrl)) {
    throw new Error("Refused to save invalid or broken image to local storage.");
  }
  const db = await openMediaDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(IMAGE_STORE, "readwrite");
    tx.objectStore(IMAGE_STORE).put({ key: projectId + ":" + sceneNumber, projectId, sceneNumber, dataUrl });
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
  db.close();
}
async function loadProjectImages(projectId) {
  const db = await openMediaDB();
  const rows = await new Promise((resolve, reject) => {
    const req = db.transaction(IMAGE_STORE, "readonly").objectStore(IMAGE_STORE).getAll();
    req.onsuccess = () => resolve(req.result.filter(row => row.projectId === projectId && isValidImageDataUrl(row.dataUrl)));
    req.onerror = () => reject(req.error);
  });
  db.close();
  return Object.fromEntries(rows.map(row => [normalizeSceneKey(row.sceneNumber), row.dataUrl]));
}
async function saveSceneVideo(projectId, sceneNumber, dataUrl, metadata = {}) {
  const normKey = normalizeSceneKey(sceneNumber);
  const db = await openMediaDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(VIDEO_STORE, "readwrite");
    tx.objectStore(VIDEO_STORE).put({ key: projectId + ":" + normKey, projectId, sceneNumber: normKey, dataUrl, metadata });
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
  db.close();
}
async function loadProjectVideos(projectId) {
  const db = await openMediaDB();
  const rows = await new Promise((resolve, reject) => {
    const req = db.transaction(VIDEO_STORE, "readonly").objectStore(VIDEO_STORE).getAll();
    req.onsuccess = () => resolve(req.result.filter(row => row.projectId === projectId));
    req.onerror = () => reject(req.error);
  });
  db.close();
  return Object.fromEntries(rows.map(row => [normalizeSceneKey(row.sceneNumber), row]));
}
async function saveVoiceover(projectId, dataUrl) {
  const db = await openMediaDB();
  await new Promise((resolve, reject) => { const tx = db.transaction(AUDIO_STORE, "readwrite"); tx.objectStore(AUDIO_STORE).put({ projectId, dataUrl }); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
  db.close();
}
async function loadVoiceover(projectId) {
  const db = await openMediaDB();
  const row = await new Promise((resolve, reject) => { const req = db.transaction(AUDIO_STORE, "readonly").objectStore(AUDIO_STORE).get(projectId); req.onsuccess = () => resolve(req.result || null); req.onerror = () => reject(req.error); });
  db.close(); return row?.dataUrl || "";
}
async function saveProjectSounds(projectId, effects) {
  const db = await openMediaDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(SOUND_STORE, "readwrite");
    tx.objectStore(SOUND_STORE).put({ projectId, effects });
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
  db.close();
}
async function loadProjectSounds(projectId) {
  const db = await openMediaDB();
  const row = await new Promise((resolve, reject) => {
    const req = db.transaction(SOUND_STORE, "readonly").objectStore(SOUND_STORE).get(projectId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return row?.effects || [];
}
async function loadLibrarySoundsFromDB() {
  const db = await openMediaDB();
  const rows = await new Promise((resolve, reject) => {
    const req = db.transaction(SOUND_LIBRARY_STORE, "readonly").objectStore(SOUND_LIBRARY_STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return rows;
}
async function saveLibrarySoundsToDB(effects) {
  const db = await openMediaDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(SOUND_LIBRARY_STORE, "readwrite");
    const store = tx.objectStore(SOUND_LIBRARY_STORE);
    store.clear();
    (effects || []).forEach(item => {
      if (item && item.id) store.put(item);
    });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
async function clearAllStudioMedia() {
  const db = await openMediaDB();
  await new Promise((resolve, reject) => {
    const stores = [IMAGE_STORE, AUDIO_STORE, SCENE_AUDIO_STORE, VIDEO_STORE, SOUND_STORE, SOUND_LIBRARY_STORE].filter(name => db.objectStoreNames.contains(name));
    const tx = db.transaction(stores, "readwrite");
    stores.forEach(name => tx.objectStore(name).clear());
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Could not clear local media."));
  });
  db.close();
}

function App() {
  const [form, setForm] = useState(initialForm);
  const [projects, setProjects] = useState([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [apiState, setApiState] = useState("checking");
  const [mobileNav, setMobileNav] = useState(false);
  const [active, setActive] = useState("create");
  const [selectedProject, setSelectedProject] = useState(null);
  const [selectedPlan, setSelectedPlan] = useState(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState("");
  const [copiedPrompt, setCopiedPrompt] = useState("");
  const [sceneImages, setSceneImages] = useState({});
  const [sceneAudios, setSceneAudios] = useState({});
  const [sceneAudioBusy, setSceneAudioBusy] = useState("");
  const [animatedClips, setAnimatedClips] = useState({});
  const [storyPrompt, setStoryPrompt] = useState("");
  const [storyProductionMode, setStoryProductionMode] = useState("shorts");
  const [storyTargetDuration, setStoryTargetDuration] = useState(45);
  const [storySceneCount, setStorySceneCount] = useState("auto");
  const [storyVisualStyle, setStoryVisualStyle] = useState("photorealistic_mythology");
  const [storyVoicePreset, setStoryVoicePreset] = useState("male_hindi");
  const [storyBusy, setStoryBusy] = useState(false);
  const [storyError, setStoryError] = useState("");
  const [allScenesBatchBusy, setAllScenesBatchBusy] = useState(false);
  const [allScenesBatchStatus, setAllScenesBatchStatus] = useState("");
  const [animationBusy, setAnimationBusy] = useState("");
  const [animationStatusText, setAnimationStatusText] = useState("");
  const [animationError, setAnimationError] = useState("");
  const [imageBusy, setImageBusy] = useState("");
  const [sceneEnhanceBusy, setSceneEnhanceBusy] = useState("");
  const [sceneUpscaleBusy, setSceneUpscaleBusy] = useState("");
  const [defaultSceneStyle, setDefaultSceneStyle] = useState("photorealistic_mythology");
  const [characterSheetBusy, setCharacterSheetBusy] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [mediaStatus, setMediaStatus] = useState(null);
  const [imageServiceConfigured, setImageServiceConfigured] = useState(null);
  const [referenceImageServiceConfigured, setReferenceImageServiceConfigured] = useState(false);
  const [referenceStatusError, setReferenceStatusError] = useState("");
  const [sceneImageMeta, setSceneImageMeta] = useState({});
  const [imageError, setImageError] = useState("");
  const [renderBusy, setRenderBusy] = useState(false);
  const [renderProgress, setRenderProgress] = useState(0);
  const [renderError, setRenderError] = useState("");
  const [webmBlob, setWebmBlob] = useState(null);
  const [mp4Busy, setMp4Busy] = useState(false);
  const [mp4Progress, setMp4Progress] = useState(0);
  const [mp4Status, setMp4Status] = useState("");
  const [buildFullStoryBusy, setBuildFullStoryBusy] = useState(false);
  const [autoTransition, setAutoTransition] = useState("fade");
  const [outroCtaEnabled, setOutroCtaEnabled] = useState(true);
  const [outroCtaText, setOutroCtaText] = useState("Like • Comment • Subscribe • Follow");
  const [ctaLikeCommentSubscribe, setCtaLikeCommentSubscribe] = useState(true);
  const [ctaFollow, setCtaFollow] = useState(true);
  const [autoTransitionsAndSfx, setAutoTransitionsAndSfx] = useState(true);
  const [batchAnimateBusy, setBatchAnimateBusy] = useState(false);
  const [batchEnhanceBusy, setBatchEnhanceBusy] = useState(false);
  const [batchAnimateConcurrency, setBatchAnimateConcurrency] = useState(2);
  const [batchClipProgress, setBatchClipProgress] = useState({});
  const [allowStillOverrideForExport, setAllowStillOverrideForExport] = useState(false);
  const [remotionPreviewEnabled, setRemotionPreviewEnabled] = useState(false);
  const [wordTimestampsJson, setWordTimestampsJson] = useState([]);
  const [wordTimestampsFileName, setWordTimestampsFileName] = useState("");
  const [wordTimestampsError, setWordTimestampsError] = useState("");
  const [hyperframesEnabled, setHyperframesEnabled] = useState(false);
  const [hyperframesClipList, setHyperframesClipList] = useState("");
  const [finalMp4Preview, setFinalMp4Preview] = useState(null);
  const [manifestFallbackNotice, setManifestFallbackNotice] = useState(null);
  const [voiceoverUrl, setVoiceoverUrl] = useState("");
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const [soundEffects, setSoundEffects] = useState([]);
  const [librarySoundEffects, setLibrarySoundEffects] = useState([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [authNeeded, setAuthNeeded] = useState(false);
  const [healthBanner, setHealthBanner] = useState("");
  const [driveStatus, setDriveStatus] = useState({ oauth_configured: false, connected: false, auto_save_enabled: false, account_email: "", asset_count: 0, redirect_uri: "" });
  const [driveAssets, setDriveAssets] = useState([]);
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveError, setDriveError] = useState("");
  const [canvaStatus, setCanvaStatus] = useState({ configured: true, connected: false, profile_name: "" });
  const [canvaBusy, setCanvaBusy] = useState(false);
  const [canvaError, setCanvaError] = useState("");
  const [canvaNotice, setCanvaNotice] = useState("");
  const [canvaPreset, setCanvaPreset] = useState("thumbnail");
  const [canvaEditBusyKey, setCanvaEditBusyKey] = useState("");
  const [canvaLastEditUrl, setCanvaLastEditUrl] = useState("");
  const [canvaImportOpen, setCanvaImportOpen] = useState(false);
  const [canvaImportDefaultTarget, setCanvaImportDefaultTarget] = useState("thumbnail");
  const [hfTokenStatus, setHfTokenStatus] = useState({
    loading: false,
    configured: false,
    token_count: 0,
    ready_count: null,
    resting_count: 0,
    invalid_count: 0,
    tokens: [],
  });
  const [hfDropdownOpen, setHfDropdownOpen] = useState(false);
  const hfDropdownRef = useRef(null);
  const [projectVoiceChoice, setProjectVoiceChoice] = useState("Charon");
  const [characterVoices, setCharacterVoices] = useState({});
  const [projectImageModel, setProjectImageModel] = useState("qwen_image");
  const [projectVideoEngine, setProjectVideoEngine] = useState("auto_cinematic");
  const [showWatermark, setShowWatermark] = useState(false);
  const [watermarkText, setWatermarkText] = useState("SANATAN STUDIO");
  const [captionLanguage, setCaptionLanguage] = useState("hindi");
  const [captionStyle, setCaptionStyle] = useState("auto");
  const [planDirty, setPlanDirty] = useState(false);
  const [planSaving, setPlanSaving] = useState(false);
  const [planSavedNote, setPlanSavedNote] = useState("");
  const [undoClear, setUndoClear] = useState(null);
  const [skipEnhance, setSkipEnhance] = useState(false);
  const [batchSummary, setBatchSummary] = useState(null);
  const [imageApprovalGate, setImageApprovalGate] = useState(true);
  const [approvedImages, setApprovedImages] = useState({});

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        let rows = await loadLibrarySoundsFromDB();
        const legacyRaw = localStorage.getItem("sanatan-studio-sound-library");
        if (legacyRaw) {
          try {
            const parsed = JSON.parse(legacyRaw);
            if (Array.isArray(parsed) && parsed.length && !rows.length) {
              rows = parsed;
              await saveLibrarySoundsToDB(parsed);
            }
          } catch { /* ignore */ }
          localStorage.removeItem("sanatan-studio-sound-library");
        }
        if (active && Array.isArray(rows)) setLibrarySoundEffects(rows);
      } catch {
        // Ignore IndexedDB unavailability cleanly.
      }
    })();
    return () => { active = false; };
  }, []);

  async function updateLibrarySoundEffects(nextEffects) {
    setLibrarySoundEffects(nextEffects);
    try { await saveLibrarySoundsToDB(nextEffects); }
    catch { setNotice("Browser IndexedDB storage is full. Remove older sound effects or export your track."); }
  }

  const formatLabel = useMemo(() => form.format === "reel" ? "9:16 · Vertical Reel" : "16:9 · YouTube", [form.format]);

  async function deleteAllProjects() {
    if (busy) return;
    const confirmed = window.confirm("Permanently delete ALL saved Studio projects, scripts, scene images, voiceovers and generated clips from this Studio? This cannot be undone.");
    if (!confirmed) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await studioFetch(`${API}/api/projects`, { method: "DELETE" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not delete saved projects.");
      await clearAllStudioMedia();
      setProjects([]);
      setSelectedProject(null);
      setSelectedPlan(null);
      setSceneImages({});
      setAnimatedClips({});
      setVoiceoverUrl("");
      setSoundEffects([]);
      setWebmBlob(null);
      setNotice(`Clean workspace ready. ${data.deleted || 0} old project(s) deleted.`);
    } catch (error) {
      setNotice(error.message || "Cleanup failed. Your saved data has not been confirmed deleted.");
    } finally {
      setBusy(false);
    }
  }

  async function loadCanvaStatus({ fromOAuthCallback = false } = {}) {
    try {
      const result = await fetchCanvaStatusWithAuth(API);
      setCanvaStatus(result.data || { configured: true, connected: false, profile_name: "" });
      if (result.authRequired && fromOAuthCallback) {
        setCanvaError("Canva OAuth callback finished — enter your Private Studio Access Key in Settings so Studio can verify and show your Canva Pro connection.");
        setAuthNeeded(true);
        setSettingsOpen(true);
        return result.data;
      }
      if (result.error) {
        setCanvaError(result.error);
      } else if (fromOAuthCallback && !result.data?.connected) {
        setCanvaError("Canva redirected back, but no active Canva session was saved. Verify CANVA_CLIENT_SECRET and Canva Developer Portal scopes.");
      } else if (result.data?.connected) {
        setCanvaError("");
      }
      return result.data;
    } catch {
      return null;
    }
  }

  async function disconnectCanva() {
    setCanvaBusy(true);
    setCanvaError("");
    try {
      await studioFetch(`${API}/api/canva/disconnect`, { method: "POST" });
      await loadCanvaStatus();
    } catch (err) {
      setCanvaError(err.message || "Could not disconnect Canva Pro.");
    } finally {
      setCanvaBusy(false);
    }
  }

  async function editAssetInCanvaPro({ key = "scene", imageData = "", videoUrl = "", title = "Sanatan Studio", preset = canvaPreset }) {
    if (canvaEditBusyKey) return;
    setCanvaEditBusyKey(key);
    setCanvaError("");
    try {
      const res = await sendAssetToCanvaEditor({
        apiBase: API,
        imageData,
        videoUrl,
        title,
        preset,
      });
      if (res?.edit_url) {
        setCanvaLastEditUrl(res.edit_url);
      }
      if (res?.popupBlocked) {
        setCanvaError("Canva design created — click 'Open in Canva Pro Editor' above if your browser blocked the new tab.");
      }
    } catch (err) {
      setCanvaError(formatApiError(err?.message || err, "Could not open asset in Canva Pro."));
    } finally {
      setCanvaEditBusyKey("");
    }
  }

  async function handleAutoCanvaThumbnail() {
    if (!selectedProject || canvaEditBusyKey) return;
    setCanvaEditBusyKey("auto-thumbnail");
    setCanvaError("");
    setCanvaNotice("");
    try {
      let srcImage =
        sceneImages.thumbnail ||
        sceneImages["1"] ||
        Object.values(sceneImages).find(v => typeof v === "string" && v.startsWith("data:image")) ||
        "";

      if (!srcImage) {
        const isShort = selectedPlan?.aspect_ratio === "9:16" || selectedProject?.format === "reel";
        const thumbPrompt = String(
          selectedPlan?.thumbnail_prompt ||
            selectedPlan?.scenes?.[0]?.visual_prompt ||
            selectedProject?.topic ||
            selectedProject?.title ||
            "Divine Sanatan devotional cinema poster"
        ).trim();
        const genRes = await studioFetch(`${API}/api/studio/images/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: thumbPrompt,
            style_preset: defaultSceneStyle || "photorealistic_mythology",
            aspect_ratio: isShort ? "9:16" : "16:9",
            model_choice: projectImageModel || "auto",
          }),
        });
        const genData = await safeParseJson(genRes);
        if (!genRes.ok || !genData?.image_data) {
          throw new Error(formatApiError(genData, "Could not generate base thumbnail artwork."));
        }
        srcImage = `data:${genData.mime_type || "image/png"};base64,${genData.image_data}`;
      }

      const thumbTitle = String(
        selectedPlan?.scenes?.[0]?.on_screen_text ||
          selectedPlan?.title ||
          selectedProject?.title ||
          "Sanatan Thumbnail"
      ).trim();

      const autoResult = await autoCreateCanvaThumbnail({
        apiBase: API,
        imageData: srcImage,
        title: thumbTitle,
        preset: selectedPlan?.canva_preset || (selectedProject?.format === "reel" ? "shorts" : "thumbnail"),
        format: "png",
      });

      await saveSceneImage(selectedProject.id, "thumbnail", autoResult.dataUrl);
      setSceneImages(curr => ({ ...curr, thumbnail: autoResult.dataUrl }));
      if (autoResult.edit_url) setCanvaLastEditUrl(autoResult.edit_url);
      setCanvaNotice(`Canva Pro Thumbnail created, exported & applied to project (${autoResult.title}).`);
      setNotice("Canva Pro 1-Click Thumbnail applied to Project Thumbnail Slot!");
      if (driveStatus?.connected) loadDriveStatusAndAssets();
    } catch (err) {
      setCanvaError(formatApiError(err?.message || err, "Auto-Create Thumbnail via Canva Pro failed."));
    } finally {
      setCanvaEditBusyKey("");
    }
  }

  async function handleImportCanvaAsset({ design, format, blob, dataUrl, targetSlot }) {
    if (!selectedProject) return;
    const isVideo = format === "mp4";
    const slot = String(targetSlot || (isVideo ? "clip:1" : "thumbnail"));

    if (isVideo || slot.startsWith("clip:")) {
      const sceneNum = slot.startsWith("clip:")
        ? slot.slice(5)
        : String(selectedPlan?.scenes?.[0]?.scene_number || 1);
      let persistUrl = dataUrl;
      if (blob && blob.size <= 16_000_000) {
        try {
          persistUrl = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result || dataUrl));
            r.onerror = () => reject(new Error("read failed"));
            r.readAsDataURL(blob);
          });
        } catch {
          persistUrl = dataUrl;
        }
      }
      const meta = {
        model: "Canva Pro Export",
        fps: 24,
        has_lip_sync: false,
        resolution_note: `Imported from Canva design "${design?.title || "Design"}" (MP4)`,
      };
      await saveSceneVideo(selectedProject.id, sceneNum, persistUrl, meta);
      setAnimatedClips(curr => ({
        ...curr,
        [sceneNum]: {
          projectId: selectedProject.id,
          sceneNumber: Number(sceneNum),
          dataUrl: persistUrl,
          metadata: meta,
        },
      }));
      setNotice(`Imported Canva MP4 "${design?.title || "Design"}" into Scene ${sceneNum} video timeline.`);
      return;
    }

    if (slot.startsWith("scene:")) {
      const sceneNum = slot.slice(6);
      await saveSceneImage(selectedProject.id, sceneNum, dataUrl);
      setSceneImages(curr => ({ ...curr, [sceneNum]: dataUrl }));
      setNotice(`Imported Canva ${format.toUpperCase()} "${design?.title || "Design"}" into Scene ${sceneNum} image.`);
      return;
    }

    await saveSceneImage(selectedProject.id, "thumbnail", dataUrl);
    setSceneImages(curr => ({ ...curr, thumbnail: dataUrl }));
    setNotice(`Imported Canva ${format.toUpperCase()} "${design?.title || "Design"}" into Project Thumbnail slot.`);
  }

  async function loadDriveStatusAndAssets() {
    try {
      const dsRes = await studioFetch(`${API}/api/drive/status`);
      if (!dsRes.ok) return;
      const ds = await safeParseJson(dsRes);
      setDriveStatus(ds);
      if (ds.connected) {
        const aRes = await studioFetch(`${API}/api/drive/assets?limit=40`);
        if (aRes.ok) {
          const ad = await safeParseJson(aRes);
          setDriveAssets(Array.isArray(ad.assets) ? ad.assets : []);
        }
      } else {
        setDriveAssets([]);
      }
    } catch {
      // Optional Drive status check silently skipped when offline.
    }
  }

  async function loadHfTokenStatus() {
    setHfTokenStatus(curr => ({ ...curr, loading: true }));
    try {
      const resp = await studioFetch(API + "/api/media/tokens-status");
      if (resp.ok) {
        const ts = await safeParseJson(resp);
        setHfTokenStatus({
          loading: false,
          configured: ts.configured !== false,
          token_count: Number(ts.token_count ?? ts.tokens?.length ?? 0),
          ready_count: typeof ts.ready_count === "number" ? ts.ready_count : 0,
          resting_count: Number(ts.resting_count ?? 0),
          invalid_count: Number(ts.invalid_count ?? 0),
          tokens: Array.isArray(ts.tokens) ? ts.tokens : [],
        });
        return;
      }
    } catch {
      // Ignore silent header poll error
    }
    setHfTokenStatus(curr => ({ ...curr, loading: false }));
  }

  useEffect(() => {
    if (!hfDropdownOpen) return undefined;
    const handleOutsideClick = (event) => {
      if (hfDropdownRef.current && !hfDropdownRef.current.contains(event.target)) {
        setHfDropdownOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setHfDropdownOpen(false);
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("touchstart", handleOutsideClick, { passive: true });
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("touchstart", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [hfDropdownOpen]);

  async function loadProjects({ fromCanvaCallback = false } = {}) {
    setApiState("checking");
    setHealthBanner("Checking Studio server health (Render cold start takes ~15–35s if asleep)...");
    const wakeTimer = window.setTimeout(() => {
      setHealthBanner("Render backend is waking up from sleep... Please wait a few seconds.");
    }, 4500);
    try {
      const healthRes = await fetch(`${API}/api/health`);
      window.clearTimeout(wakeTimer);
      if (!healthRes.ok) throw new Error("Backend warming up or database offline");

      const savedToken = await getStudioAccessToken();
      if (savedToken) setTokenInput(savedToken);

      const response = await studioFetch(`${API}/api/projects`);
      if (response.status === 401 || response.status === 503) {
        setApiState("online");
        setAuthNeeded(true);
        setHealthBanner("Backend awake! Enter your Private Studio Access Key in Settings to unlock workspace data.");
        await loadCanvaStatus({ fromOAuthCallback: fromCanvaCallback });
        return;
      }
      if (!response.ok) throw new Error("API unavailable");
      const data = await safeParseJson(response);
      setProjects(data.projects || []);
      setApiState("online");
      setAuthNeeded(false);
      setHealthBanner("");
      try {
        const statusResponse = await studioFetch(API + "/api/media/status");
        if (statusResponse.ok) {
          const ms = await safeParseJson(statusResponse);
          setMediaStatus(ms);
          setImageServiceConfigured(ms.image_generation_configured === true);
          setReferenceImageServiceConfigured(ms.reference_image_generation_configured === true);
          setReferenceStatusError(
            ms.reference_image_generation_configured === true
              ? ""
              : "Reference-image locking is not confirmed active by /api/media/status.",
          );
        } else {
          setReferenceImageServiceConfigured(false);
          setReferenceStatusError(`Could not confirm reference-image support (/api/media/status HTTP ${statusResponse.status}).`);
        }
      } catch {
        setImageServiceConfigured(false);
        setReferenceImageServiceConfigured(false);
        setReferenceStatusError("Could not reach /api/media/status — character reference locking unconfirmed.");
      }
      await Promise.all([
        loadDriveStatusAndAssets(),
        loadHfTokenStatus(),
      ]);
      const cs = await loadCanvaStatus({ fromOAuthCallback: fromCanvaCallback });
      if (fromCanvaCallback && cs?.connected) {
        setCanvaNotice(`Connected to Canva Pro${cs.profile_name ? ` as ${cs.profile_name}` : ""}!`);
      } else if (fromCanvaCallback) {
        setCanvaNotice("");
      }
    } catch {
      window.clearTimeout(wakeTimer);
      setApiState("offline");
      setHealthBanner("Backend server is asleep or unreachable. Tap Wake / Retry to reconnect.");
    }
  }

  useEffect(() => {
    const { canvaConnectedParam, canvaErrorParam } = consumeCanvaCallbackParams();
    if (canvaConnectedParam) {
      setCanvaNotice("Canva Pro authorized! Verifying session…");
      setNotice("Canva Pro connected successfully!");
      setCanvaError("");
    } else if (canvaErrorParam) {
      setCanvaNotice("");
      setCanvaError(`Canva connection error: ${canvaErrorParam}`);
    }
    loadProjects({ fromCanvaCallback: canvaConnectedParam });
    function onAuthRequired() {
      setAuthNeeded(true);
      setSettingsOpen(true);
    }
    function onDriveMessage(event) {
      if (event?.data?.type === "sanatan-drive-connected") {
        setDriveError("");
        loadDriveStatusAndAssets();
      }
    }
    window.addEventListener("sanatan-auth-required", onAuthRequired);
    window.addEventListener("message", onDriveMessage);
    return () => {
      window.removeEventListener("sanatan-auth-required", onAuthRequired);
      window.removeEventListener("message", onDriveMessage);
    };
  }, []);

  async function saveWorkspaceToken(e) {
    e?.preventDefault();
    await setStudioAccessToken(tokenInput);
    setAuthNeeded(false);
    await loadProjects();
  }

  async function connectGoogleDrive() {
    setDriveBusy(true);
    setDriveError("");
    try {
      const res = await studioFetch(`${API}/api/drive/auth/start?origin=${encodeURIComponent(window.location.origin)}`);
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.detail || "Could not start Google Drive OAuth flow.");
      window.open(data.auth_url, "sanatan_drive_oauth", "width=540,height=680");
    } catch (err) {
      setDriveError(err.message || "Google Drive connection failed.");
    } finally {
      setDriveBusy(false);
    }
  }

  async function disconnectGoogleDrive() {
    setDriveBusy(true);
    setDriveError("");
    try {
      await studioFetch(`${API}/api/drive/disconnect`, { method: "POST" });
      await Promise.all([
        loadDriveStatusAndAssets(),
        loadHfTokenStatus(),
      ]);
    } catch (err) {
      setDriveError(err.message || "Could not disconnect Google Drive.");
    } finally {
      setDriveBusy(false);
    }
  }

  async function downloadDriveAsset(asset) {
    if (!asset?.id) return;
    try {
      const { blobUrl } = await studioFetchBlobUrl(`${API}/api/drive/assets/${encodeURIComponent(asset.id)}/stream`, 120000);
      try {
        const fetched = await fetch(blobUrl);
        const blob = await fetched.blob();
        await exportMediaFile({
          blob,
          fileName: asset.file_name || `drive-asset-${asset.id}.bin`,
          title: asset.file_name || "Drive Asset",
        });
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    } catch (err) {
      setDriveError(err.message || "Could not download file from Google Drive.");
    }
  }

  async function openProject(project) {
    setSelectedProject(project);
    setSelectedPlan(null);
    setPlanError("");
    setPlanDirty(false);
    setPlanSavedNote("");
    setSceneImages({});
    setSceneAudios({});
    setAnimatedClips({});
    setAnimationBusy("");
    setAnimationStatusText("");
    setAnimationError("");
    setImageBusy("");
    setImageError("");
    setSceneAudioBusy("");
    setBatchAnimateBusy(false);
    setBatchEnhanceBusy(false);
    setVoiceoverUrl("");
    setSoundEffects([]);
    setWebmBlob(null);
    setRenderProgress(0);
    setMp4Progress(0);
    setMp4Status("");
    setBatchClipProgress({});
    setManifestFallbackNotice(null);
    setAllowStillOverrideForExport(false);
    setFinalMp4Preview(prev => {
      if (prev?.blobUrl?.startsWith("blob:")) {
        try { URL.revokeObjectURL(prev.blobUrl); } catch {}
      }
      return null;
    });
    setVoiceError("");
    setRenderError("");
    try {
      setSceneImages(await loadProjectImages(project.id));
      setSceneAudios(await loadProjectSceneAudios(project.id));
      setAnimatedClips(await loadProjectVideos(project.id));
      setVoiceoverUrl(await loadVoiceover(project.id));
      setSoundEffects(await loadProjectSounds(project.id));
    } catch { setImageError("Saved project media could not be read from this browser. Downloaded copies remain safe."); }
    try {
      const response = await studioFetch(`${API}/api/projects/${project.id}/plan`);
      if (!response.ok) throw new Error("Could not load this project plan.");
      const data = await safeParseJson(response);
      const loaded = data.plan || null;
      setSelectedPlan(loaded);
      if (loaded) {
        const loadedVoice = String(loaded.voice_id || "").trim();
        setProjectVoiceChoice(
          loadedVoice && loadedVoice !== "hindi_toddler_girl_2" && loadedVoice !== "toddler_girl"
            ? loadedVoice
            : "Charon"
        );
        setCharacterVoices(
          loaded.character_voices && typeof loaded.character_voices === "object"
            ? loaded.character_voices
            : {}
        );
        if (loaded.image_model_choice) {
          setProjectImageModel(loaded.image_model_choice === "qwen-image" ? "qwen_image" : loaded.image_model_choice);
        } else {
          setProjectImageModel("qwen_image");
        }
        if (loaded.video_engine) setProjectVideoEngine(loaded.video_engine);
        if (typeof loaded.show_watermark === "boolean") setShowWatermark(loaded.show_watermark);
        if (loaded.watermark_text) setWatermarkText(loaded.watermark_text);
        if (loaded.caption_language) setCaptionLanguage(loaded.caption_language);
        if (loaded.caption_style) setCaptionStyle(loaded.caption_style);
      }
    } catch (error) { setPlanError(error.message || "Could not load the saved plan."); }
  }

  async function saveProjectPlanEdits(overridePlan = null) {
    if (!selectedProject) return;
    const planToSave = overridePlan || selectedPlan;
    if (!planToSave) return;
    setPlanSaving(true);
    setPlanSavedNote("");
    try {
      const enriched = {
        ...planToSave,
        voice_id: projectVoiceChoice,
        character_voices: characterVoices,
        image_model_choice: projectImageModel,
        video_engine: projectVideoEngine,
        show_watermark: showWatermark,
        watermark_text: watermarkText,
        caption_language: captionLanguage,
        caption_style: captionStyle,
      };
      const res = await studioFetch(`${API}/api/projects/${selectedProject.id}/plan`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: enriched }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.detail || "Could not save storyboard edits.");
      if (data.plan) setSelectedPlan(data.plan);
      setPlanDirty(false);
      setPlanSavedNote("Saved to PostgreSQL database.");
      window.setTimeout(() => setPlanSavedNote(""), 2800);
    } catch (err) {
      setPlanError(err.message || "Could not save storyboard edits.");
    } finally {
      setPlanSaving(false);
    }
  }

  async function updateSoundEffects(nextEffects) {
    setSoundEffects(nextEffects);
    if (selectedProject) {
      try { await saveProjectSounds(selectedProject.id, nextEffects); }
      catch { setRenderError("Sound effects could not be saved in this browser. Keep a copy of the exported video."); }
    }
  }

  async function generatePlan() {
    if (!selectedProject) return;
    setPlanBusy(true); setPlanError("");
    try { const response = await studioFetch(`${API}/api/projects/${selectedProject.id}/plan`, { method: "POST" });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(data.detail || "Script generation failed.");
      setSelectedPlan(data.plan);
      setProjects(current => current.map(project => project.id === selectedProject.id ? {...project, status:"script_ready"} : project));
    } catch (error) { setPlanError(error.message || "Could not generate the script."); }
    finally { setPlanBusy(false); }
  }
  async function makeCharacterReferenceImage(imageUrl) {
    return resizeImageDataUrl(imageUrl, 448, 0.86);
  }

  function updateSceneField(sceneNumber, field, value) {
    setSelectedPlan(curr => {
      if (!curr?.scenes) return curr;
      return {
        ...curr,
        scenes: curr.scenes.map(sc =>
          Number(sc.scene_number) === Number(sceneNumber) ? { ...sc, [field]: value } : sc
        ),
      };
    });
    setPlanDirty(true);
  }

  async function enhanceScenePrompt(scene) {
    if (!scene?.visual_prompt || sceneEnhanceBusy) return;
    const key = String(scene.scene_number);
    const busyKey = `${key}:image`;
    const styleKey = scene.style_preset || defaultSceneStyle;
    const ratio = scene.aspect_ratio || selectedPlan?.aspect_ratio || (selectedProject?.format === "reel" ? "9:16" : "16:9");
    const lang = selectedProject?.language || "Hindi";
    const cacheVersion = `image:${resolveModelCacheVersion(projectImageModel, MODEL_CACHE_VERSIONS.default)}`;

    // Always read local prompt cache first; when skipEnhance is ON, never hit the API on a cache miss
    const cached = getEnhancedPromptFromCache(scene.visual_prompt, styleKey, ratio, lang, cacheVersion);
    if (cached) {
      updateSceneField(scene.scene_number, "visual_prompt", cached);
      return;
    }
    if (skipEnhance) {
      setImageError("Skip Enhance is ON and no cached image prompt was found — API enhancement call skipped to save quota.");
      return;
    }

    setSceneEnhanceBusy(busyKey);
    setImageError("");
    try {
      const response = await studioFetch(`${API}/api/studio/images/enhance-prompt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: scene.visual_prompt,
          mode: "image",
          style_preset: styleKey,
          aspect_ratio: ratio,
          language: lang,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not enhance image prompt.");
      if (data.enhanced_prompt) {
        updateSceneField(scene.scene_number, "visual_prompt", data.enhanced_prompt);
        saveEnhancedPromptToCache(scene.visual_prompt, styleKey, ratio, lang, data.enhanced_prompt, cacheVersion);
      }
    } catch (error) {
      setImageError(error.message || "Image prompt enhancement failed.");
    } finally {
      setSceneEnhanceBusy("");
    }
  }

  async function enhanceFullNarration() {
    const rawText = String(selectedPlan?.full_narration || "").trim();
    if (!rawText || sceneEnhanceBusy) return;
    const busyKey = "full:narration";
    const styleKey = `narration:full:${defaultSceneStyle}`;
    const ratio = selectedPlan?.aspect_ratio || (selectedProject?.format === "reel" ? "9:16" : "16:9");
    const lang = selectedProject?.language || "Hindi";
    const cacheVersion = `narration:${MODEL_CACHE_VERSIONS.default}`;

    const cached = getEnhancedPromptFromCache(rawText, styleKey, ratio, lang, cacheVersion);
    if (cached) {
      setSelectedPlan(curr => (curr ? { ...curr, full_narration: cached } : curr));
      setPlanDirty(true);
      return;
    }
    if (skipEnhance) {
      setVoiceError("Skip Enhance is ON and no cached full narration was found — API call skipped to save quota.");
      return;
    }

    setSceneEnhanceBusy(busyKey);
    setVoiceError("");
    try {
      const response = await studioFetch(`${API}/api/studio/images/enhance-prompt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: rawText,
          mode: "narration",
          style_preset: defaultSceneStyle,
          aspect_ratio: ratio,
          language: lang,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not enhance full narration.");
      if (data.enhanced_prompt) {
        const nextLine = String(data.enhanced_prompt).trim();
        setSelectedPlan(curr => (curr ? { ...curr, full_narration: nextLine } : curr));
        setPlanDirty(true);
        saveEnhancedPromptToCache(rawText, styleKey, ratio, lang, nextLine, cacheVersion);
      }
    } catch (error) {
      setVoiceError(error.message || "Full narration enhancement failed.");
    } finally {
      setSceneEnhanceBusy("");
    }
  }

  async function enhanceSceneAnimationPrompt(scene) {
    const rawAnim = String(scene?.animation_prompt || scene?.motion_prompt || "").trim();
    if (!rawAnim || sceneEnhanceBusy) return;
    const key = String(scene.scene_number);
    const busyKey = `${key}:animation`;
    const styleKey = `animation:${scene.style_preset || defaultSceneStyle}`;
    const ratio = scene.aspect_ratio || selectedPlan?.aspect_ratio || (selectedProject?.format === "reel" ? "9:16" : "16:9");
    const lang = selectedProject?.language || "Hindi";
    const cacheVersion = `animation:${resolveModelCacheVersion(projectVideoEngine, MODEL_CACHE_VERSIONS.default)}`;

    const cached = getEnhancedPromptFromCache(rawAnim, styleKey, ratio, lang, cacheVersion);
    if (cached) {
      updateSceneField(scene.scene_number, "animation_prompt", cached);
      return;
    }
    if (skipEnhance) {
      setAnimationError("Skip Enhance is ON and no cached animation prompt was found — API call skipped to save quota.");
      return;
    }

    setSceneEnhanceBusy(busyKey);
    setAnimationError("");
    try {
      const response = await studioFetch(`${API}/api/studio/images/enhance-prompt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: rawAnim,
          mode: "animation",
          style_preset: scene.style_preset || defaultSceneStyle,
          aspect_ratio: ratio,
          language: lang,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not enhance animation prompt.");
      if (data.enhanced_prompt) {
        setSelectedPlan(curr => {
          if (!curr?.scenes) return curr;
          return {
            ...curr,
            scenes: curr.scenes.map(sc => {
              if (Number(sc.scene_number) !== Number(scene.scene_number)) return sc;
              return {
                ...sc,
                animation_prompt: data.motion_prompt || data.enhanced_prompt,
                motion_prompt: data.motion_prompt || data.enhanced_prompt,
                ...(data.camera_angle ? { camera_angle: data.camera_angle } : {}),
                ...(Number(data.subject_count) >= 1 ? { subject_count: Number(data.subject_count) } : {}),
                ...(data.negative_prompt ? { negative_prompt: data.negative_prompt } : {}),
              };
            }),
          };
        });
        setPlanDirty(true);
        saveEnhancedPromptToCache(rawAnim, styleKey, ratio, lang, data.motion_prompt || data.enhanced_prompt, cacheVersion);
      }
    } catch (error) {
      setAnimationError(error.message || "Animation prompt enhancement failed.");
    } finally {
      setSceneEnhanceBusy("");
    }
  }

  async function upscaleSceneImage(scene) {
    const key = String(scene.scene_number);
    const existing = sceneImages[key];
    if (!selectedProject || !existing || sceneUpscaleBusy) return;
    setSceneUpscaleBusy(key);
    setImageError("");
    try {
      const response = await studioFetch(`${API}/api/studio/images/upscale`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_data: existing, scale: 2 }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Upscale failed.");
      const upscaledUrl = `data:${data.mime_type || "image/png"};base64,${data.image_data}`;
      setSceneImages(current => ({ ...current, [key]: upscaledUrl }));
      try { await saveSceneImage(selectedProject.id, key, upscaledUrl); } catch { /* ignore storage quota */ }
    } catch (error) {
      setImageError(error.message || "Could not upscale scene image.");
    } finally {
      setSceneUpscaleBusy("");
    }
  }

  function characterIdentityText(character) {
    const traits = Object.entries(character?.visual_identity || {})
      .filter(([, value]) => Boolean(value))
      .map(([name, value]) => `${name}: ${value}`).join("; ");
    const negatives = (character?.negative_constraints || []).filter(Boolean).join("; ");
    return [
      `${character?.display_name || "Character"} — ${traits}`,
      character?.fixed_attributes?.length ? `Fixed identity: ${character.fixed_attributes.join("; ")}` : "",
      negatives ? `Strictly avoid: ${negatives}` : "",
    ].filter(Boolean).join(". ");
  }

  function buildCharacterSheetPrompt(character) {
    const identity = characterIdentityText(character);
    const vi = character?.visual_identity || {};
    const wardrobeParts = [
      vi.costume ? `Wearing ONLY: ${vi.costume}` : "",
      vi.crown ? `Headwear/Crown: ${vi.crown}` : "",
      vi.jewellery ? `Ornaments: ${vi.jewellery}` : "",
      vi.attributes ? `Sacred props/attributes: ${vi.attributes}` : "",
    ].filter(Boolean);
    const negList = Array.isArray(character?.negative_constraints)
      ? character.negative_constraints.filter(Boolean).join(", ")
      : "";
    const cidLow = String(character?.character_id || "").toLowerCase();
    const lowAll = `${cidLow} ${character?.display_name || ""} ${identity} ${negList}`.toLowerCase();
    const isShivaSheet = cidLow.includes("shiva") || cidLow.includes("mahadev") || lowAll.includes("शिव") || lowAll.includes("महादेव");
    const isMohiniSheet = cidLow.includes("mohini") || lowAll.includes("mohini") || lowAll.includes("मोहिनी");
    const isBhasmasuraSheet = cidLow.includes("bhasmasur") || lowAll.includes("भस्मासुर");
    const isKrishnaSheet = cidLow.includes("krishna") || lowAll.includes("krishna") || lowAll.includes("कृष्ण");
    const isHumbleAscetic = ["sudama", "सुदामा", "poor", "torn", "simple white dhoti", "no gold"].some(t => lowAll.includes(t));
    const isNoCrown = isHumbleAscetic || isShivaSheet || isBhasmasuraSheet;
    const canonicalLock = isShivaSheet
      ? "CANONICAL ENGLISH LOCK FOR LORD SHIVA: ash-fair complexion with subtle blue Neelkanth throat, matted dark jata topknot hair adorned with a glowing silver crescent moon, white tripundra ash marks, third eye on forehead, coiled black cobra around neck, rudraksha beads, wearing simple tiger-skin waist wrap, holding brass trishul and damaru."
      : isBhasmasuraSheet
        ? "CANONICAL ENGLISH LOCK FOR BHASMASURA: dust-covered dark-bronze muscular demon warrior, bare uncovered head with wild tousled dark hair, dark rustic tree-bark and worn cloth drape, bone and rudraksha necklace."
        : isMohiniSheet
          ? "CANONICAL ENGLISH LOCK FOR MOHINI: enchantingly graceful Indian female celestial dancer, lotus-glow complexion, gold gemstone temple crown, dark wavy hair with jasmine flowers, rich crimson-and-gold silk saree and classical ornaments."
          : isKrishnaSheet
            ? "CANONICAL ENGLISH LOCK FOR SHRI KRISHNA: radiant dark cloud-blue complexion, Vaishnava Urdhva Pundra tilak, golden crown with single peacock feather, lustrous yellow silk pitambara dhoti."
            : "";
    const wardrobeLine = wardrobeParts.length
      ? `${wardrobeParts.join(". ")}.`
      : isHumbleAscetic
        ? "Wearing a simple humble worn white cotton dhoti, NO crown, NO gold jewelry, authentic weathered fabric."
        : "Wearing authentic character-appropriate traditional Indian attire matching the identity bible with detailed natural fabric and realistic skin pores.";
    const negativeRule = [
      negList,
      isShivaSheet ? "no golden crown, no royal metal mukut, no red or yellow royal silk robes" : "",
      isHumbleAscetic ? "no crown, no gold jewelry, no royal silk robes" : isNoCrown ? "no crown" : "",
    ]
      .filter(Boolean)
      .join(", ");
    if (!isPhotorealisticStyle(defaultSceneStyle)) {
      const styleLabel = (IMAGE_STYLE_PRESETS.find(p => p.id === defaultSceneStyle) || {}).label || defaultSceneStyle;
      return `Single-frame FULL-BODY HEAD-TO-TOE character reference sheet in ${styleLabel} style for ${character.display_name}, standing naturally and facing camera, complete figure from crown/head down to feet clearly visible with generous headroom and visible floor/ground beneath feet (NEVER legs-only, NEVER cropped torso, NEVER cut-off head). ${canonicalLock ? `${canonicalLock} ` : ""}Identity bible: ${identity.slice(0, 620)}. Tradition: ${(character.tradition_note || "").slice(0, 120)}. ${wardrobeLine} Clean cohesive ink/color/brush style matching ${styleLabel}, consistent proportions, exactly two arms and five-fingered hands, uncluttered Sanatan/mythological backdrop. ${negativeRule ? `CRITICAL EXCLUSIONS: ${negativeRule}, cropped head, legs only, half body crop. ` : "CRITICAL EXCLUSIONS: cropped head, legs only, half body crop. "}No photorealistic live-action photo, no 3D render, no collage, no multiple views, no text, no watermark.`;
    }
    return `A single-frame PHOTOGRAPH from a big-budget live-action Indian mythological feature film. One real human actor portraying ${character.display_name}, full-body, standing naturally and facing camera, entire figure visible, face clearly visible and sharply focused. ${canonicalLock ? `${canonicalLock} ` : ""}Identity bible: ${identity.slice(0, 620)}. Tradition: ${(character.tradition_note || "").slice(0, 120)}. ${wardrobeLine} Photographed on a real cinematic set with a fitting atmospheric background, anamorphic 50mm cinema lens, shallow depth of field, dramatic motivated key light and subtle rim light, natural human proportions, realistic eyes and hands, restrained film color grade, high dynamic range. ${negativeRule ? `CRITICAL EXCLUSIONS: ${negativeRule}. ` : ""}Must look like a frame captured by a professional movie camera, NOT concept art. Absolutely no illustration, no painting, no cartoon, no anime, no CGI, no 3D render, no game character, no plastic skin, no collage, no multiple views, no text, no watermark.`;
  }

  function matchCharactersForScene(scene) {
    const bibles = selectedPlan?.character_bibles || [];
    if (!bibles.length) return [];
    const ids = Array.isArray(scene?.character_ids) ? scene.character_ids : [];
    const visualLower = String(scene?.visual_prompt || "").toLowerCase();
    const fullLower = `${scene?.visual_prompt || ""} ${scene?.dialogue_hindi || ""} ${scene?.title || ""}`.toLowerCase();
    const matchesInText = (character, text) => {
      const cidLow = String(character.character_id || "").toLowerCase();
      const cname = String(character.display_name || "").toLowerCase();
      const cidSubTokens = cidLow.split(/[-_\s]+/).filter(tok => tok.length >= 4 && !["lord", "shri", "shree", "bhagwan", "asur", "asura", "devi", "form", "roop", "avatar", "vishnu"].includes(tok));
      const tokens = cname.split(/[\s,()/]+/).filter(tok => tok.length >= 3 && !["lord", "shri", "shree", "bhagwan", "भगवान", "श्री", "देवी", "रूप", "असुर"].includes(tok));
      const aliasHit =
        ((cidLow.includes("shiva") || cidLow.includes("mahadev")) && /\b(shiva|mahadev|bholenath)\b|शिव|महादेव|भोलेनाथ/.test(text)) ||
        (cidLow.includes("mohini") && /\bmohini\b|मोहिनी/.test(text)) ||
        (cidLow.includes("bhasmasur") && /\bbhasmasur\w*\b|भस्मासुर/.test(text));
      if (aliasHit) return true;
      if (cname && text.includes(cname)) return true;
      if (cidLow && text.includes(cidLow.replace(/-/g, " "))) return true;
      if (cidSubTokens.some(tok => text.includes(tok))) return true;
      return tokens.some(tok => text.includes(tok));
    };
    const matchedInVisual = visualLower ? bibles.filter(character => matchesInText(character, visualLower)) : [];
    if (Array.isArray(scene?.character_ids) && ids.length === 0 && matchedInVisual.length === 0) {
      return [];
    }
    const matched = matchedInVisual.length
      ? matchedInVisual
      : bibles.filter(character => ids.includes(character.character_id) || matchesInText(character, fullLower));
    return matched.length ? matched : bibles.slice(0, 2);
  }

  async function generateCharacterSheets() {
    if (!selectedProject || characterSheetBusy) return true;
    const characters = selectedPlan?.character_bibles || [];
    if (!characters.length) return true;
    setCharacterSheetBusy(true); setImageError("");
    try {
      for (const character of characters) {
        const key = `character-sheet:${character.character_id}`;
        const refKey = `character-reference:${character.character_id}`;
        const existingSheet = sceneImages[key];
        if (isValidImageDataUrl(existingSheet)) {
          if (!isValidImageDataUrl(sceneImages[refKey])) {
            try {
              const referenceImage = await makeCharacterReferenceImage(existingSheet);
              if (isValidImageDataUrl(referenceImage)) {
                setSceneImages(current => ({ ...current, [refKey]: referenceImage }));
                await saveSceneImage(selectedProject.id, refKey, referenceImage);
              }
            } catch {}
          }
          continue;
        }
        if (existingSheet) {
          setSceneImages(current => {
            const next = { ...current };
            delete next[key];
            delete next[refKey];
            return next;
          });
        }
        const prompt = buildCharacterSheetPrompt(character);
        const negativePrompt = (character.negative_constraints || []).filter(Boolean).join(", ");
        const projectSeed = computeProjectSeed(selectedProject.id);
        const response = await studioFetch(`${API}/api/projects/${selectedProject.id}/scenes/0/image`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: createRequestTimeoutSignal(165_000),
          body: JSON.stringify({
            prompt,
            negative_prompt: negativePrompt,
            aspect_ratio: selectedPlan?.aspect_ratio || (selectedProject.format === "reel" ? "9:16" : "16:9"),
            style_preset: defaultSceneStyle,
            model_choice: projectImageModel || "qwen_image",
            seed: projectSeed,
          })
        });
        const data = await safeParseJson(response);
        if (!response.ok) throw new Error(data.detail || `Could not create the ${character.display_name} character sheet.`);
        const imageUrl = validateAndBuildImageDataUrl(data, `Character sheet (${character.display_name})`);
        await verifyImageLoads(imageUrl);
        setSceneImages(current => ({ ...current, [key]: imageUrl }));
        try {
          await saveSceneImage(selectedProject.id, key, imageUrl);
          let referenceImage = "";
          try {
            referenceImage = await makeCharacterReferenceImage(imageUrl);
          } catch {
            referenceImage = imageUrl;
          }
          if (isValidImageDataUrl(referenceImage)) {
            setSceneImages(current => ({ ...current, [refKey]: referenceImage }));
            await saveSceneImage(selectedProject.id, refKey, referenceImage);
          }
        } catch { setImageError("Character sheet generated, but browser storage could not save its reference copy. Download it before continuing."); }
      }
      return true;
    } catch (error) {
      setImageError(error.message || "Character sheet generation failed.");
      return false;
    } finally { setCharacterSheetBusy(false); }
  }

  async function batchEnhanceAllAnimationPrompts() {
    if (!selectedProject || !selectedPlan?.scenes?.length || batchEnhanceBusy) return;
    if (skipEnhance) {
      setAnimationError("Skip Enhance is ON — turn it off in Settings to run the single Gemini batch animation enhancer.");
      return;
    }
    setBatchEnhanceBusy(true);
    setAnimationError("");
    try {
      const ordered = sortScenesByIndex(selectedPlan.scenes);
      const ratio = selectedPlan?.aspect_ratio || (selectedProject.format === "reel" ? "9:16" : "16:9");
      const lang = selectedProject.language || "Hindi";
      const payloadScenes = [];
      for (const sc of ordered) {
        const k = String(sc.scene_number);
        const voDur = Number(sc.vo_duration_sec || sceneAudios[k]?.metadata?.voiceOverDurationSec || 0);
        const sp = computeVoSubClipPlan(voDur, sc.duration_sec || 5, 5.5, sc.scene_number);
        const beats = buildPartWiseBeats(sc, sp, sc.aspect_ratio || ratio);
        for (let i = 0; i < sp.clipCount; i += 1) {
          payloadScenes.push({
            scene_number: Number(sc.scene_number),
            part_label: sp.partLabels[i],
            title: sc.title || `Clip ${sc.scene_number}`,
            duration_sec: sp.clipDurations[i],
            dialogue_hindi: beats.partNarrations[i] || sc.dialogue_hindi || sc.narration || "",
            visual_prompt: sc.visual_prompt || "",
            animation_prompt: beats.partMotionPrompts[i] || sc.animation_prompt || sc.motion_prompt || "",
          });
        }
      }
      const resp = await studioFetch(`${API}/api/studio/animation/batch-enhance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenes: payloadScenes, aspect_ratio: ratio, language: lang }),
      });
      const data = await safeParseJson(resp);
      if (!resp.ok) throw new Error(data.detail || "Batch animation enhance failed.");
      const returned = Array.isArray(data.items) ? data.items : [];
      if (!returned.length) return;
      setSelectedPlan(curr => {
        if (!curr?.scenes) return curr;
        return {
          ...curr,
          scenes: curr.scenes.map(sc => {
            const scNorm = normalizeSceneKey(sc.scene_number);
            const matching = returned.filter(it => normalizeSceneKey(it.scene_number) === scNorm);
            if (!matching.length) return sc;
            const normalizedParts = matching.map((m, idx) => ({
              part_label: normalizePartLabel(m.part_label, scNorm, idx, matching.length),
              motion_prompt: m.motion_prompt,
              camera_angle: m.camera_angle,
              subject_count: m.subject_count,
              negative_prompt: m.negative_prompt,
            }));
            const first = normalizedParts[0];
            return {
              ...sc,
              animation_prompt: first.motion_prompt || sc.animation_prompt,
              motion_prompt: first.motion_prompt || sc.motion_prompt,
              camera_angle: first.camera_angle || sc.camera_angle,
              subject_count: first.subject_count || sc.subject_count,
              negative_prompt: first.negative_prompt || sc.negative_prompt,
              animation_parts: normalizedParts,
            };
          }),
        };
      });
      setPlanDirty(true);
    } catch (err) {
      setAnimationError(err.message || "Batch animation enhancement failed.");
    } finally {
      setBatchEnhanceBusy(false);
    }
  }

  async function generateSceneImage(scene, availableImages = sceneImages) {
    if (!selectedProject || !scene?.visual_prompt) return false;
    const key = String(scene.scene_number);
    setImageBusy(key); setImageError("");
    try {
      const characters = matchCharactersForScene(scene);
      const continuity = characters.map(characterIdentityText).join("\n");
      const characterNegatives = characters
        .flatMap(character => Array.isArray(character.negative_constraints) ? character.negative_constraints : [])
        .filter(Boolean)
        .join(", ");
      const voDurSec = Number(scene.vo_duration_sec || sceneAudios[key]?.metadata?.voiceOverDurationSec || 0);
      const splitPlan = voDurSec > 5.0 ? computeVoSubClipPlan(voDurSec, scene.duration_sec || 5, 5.5, scene.scene_number) : null;
      const partCount = splitPlan ? splitPlan.clipCount : 1;
      const sceneAspectRatio = scene.aspect_ratio || selectedPlan?.aspect_ratio || (selectedProject.format === "reel" ? "9:16" : "16:9");
      const beats = splitPlan ? buildPartWiseBeats(scene, splitPlan, sceneAspectRatio) : null;
      const baseRefImages = referenceImageServiceConfigured
        ? characters
            .map(character => availableImages[`character-reference:${character.character_id}`] || availableImages[`character-sheet:${character.character_id}`])
            .filter(isValidImageDataUrl)
            .slice(0, 3)
        : [];
      const refLabels = referenceImageServiceConfigured ? characters.slice(0, 3).map(character => character.display_name) : [];
      const refsExpected = baseRefImages.length > 0 || partCount > 1;

      const projectSeed = computeProjectSeed(selectedProject.id);
      let firstImageUrl = "";
      let prevPartImageUrl = "";
      let anyRefDropped = false;
      let anyRefUnused = false;
      let anyFallbackUsed = false;
      let lastModelUsed = "";
      const newImageUpdates = {};

      for (let pIdx = 0; pIdx < partCount; pIdx += 1) {
        const partLbl = splitPlan ? splitPlan.partLabels[pIdx] : key;
        const beatNote = partCount > 1
          ? `PART ${partLbl} (${pIdx + 1}/${partCount} continuous shot${pIdx === 0 ? " — opening beat" : " — seamless continuation from previous part with distinct natural pose & angle progression"}): ${beats?.partNarrations?.[pIdx] || ""}`
          : "";
        const rawVisual = String(scene.visual_prompt).trim();
        const lockMarker = "CHARACTER APPEARANCE LOCK:";
        const lockIdx = rawVisual.indexOf(lockMarker);
        const sceneBody = lockIdx >= 0 ? rawVisual.slice(0, lockIdx).trim() : rawVisual;
        const preservedLock = lockIdx >= 0 ? rawVisual.slice(lockIdx).trim().slice(0, 700) : "";
        const sceneDirection = [sceneBody.slice(0, 900), preservedLock].filter(Boolean).join(" ");
        const multiSubjectNote = characters.length >= 2
          ? `TWO DISTINCT SUBJECTS IN FRAME (${characters.map(c => c.display_name).join(" & ")}): Render each listed character clearly separated with their own distinct face, gender, posture, and attire — never merge outfits or omit any figure.`
          : "";
        const identityDirection = continuity
          ? `CANONICAL CHARACTER IDENTITY — keep face, complexion, hair, costume, crown/no-crown rules, jewellery and sacred attributes strictly unchanged: ${continuity.slice(0, 950)}`
          : "";
        const framingNote = "FULL-BODY HEAD-TO-TOE Sanatan/mythological scene framing, generous headroom and uncropped feet/hands, strictly 2 arms and 5 fingers per hand.";
        const avoidDirection = characterNegatives ? `STRICT COSTUME AVOIDANCE: ${characterNegatives}` : "";
        const prompt = [sceneDirection, beatNote, multiSubjectNote, identityDirection, framingNote, avoidDirection]
          .filter(Boolean)
          .join("\n\n")
          .slice(0, 2800);

        const chainAnchor = prevPartImageUrl || firstImageUrl;
        const prevAnchorLabel = pIdx > 0 && splitPlan?.partLabels?.[pIdx - 1]
          ? `Previous Part ${splitPlan.partLabels[pIdx - 1]}`
          : `Previous Part ${splitPlan?.partLabels?.[0] || "1A"}`;
        const refsForPart = pIdx > 0 && chainAnchor
          ? [chainAnchor, ...baseRefImages].filter(isValidImageDataUrl).slice(0, 4)
          : baseRefImages;

        const response = await studioFetch(`${API}/api/projects/${selectedProject.id}/scenes/${scene.scene_number}/image`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: createRequestTimeoutSignal(165_000),
          body: JSON.stringify({
            prompt,
            negative_prompt: [characterNegatives, "cropped head, legs only, half body crop, extra limbs, duplicate characters"].filter(Boolean).join(", "),
            aspect_ratio: scene.aspect_ratio || selectedPlan?.aspect_ratio || (selectedProject.format === "reel" ? "9:16" : "16:9"),
            style_preset: scene.style_preset || defaultSceneStyle,
            model_choice: projectImageModel || "qwen_image",
            seed: projectSeed,
            reference_images: refsForPart,
            reference_labels: pIdx > 0 && chainAnchor ? [prevAnchorLabel, ...refLabels].slice(0, 4) : refLabels,
            reference_weight: 0.78
          })
        });
        const data = await safeParseJson(response);
        if (!response.ok) throw new Error(data.detail || `Image generation failed (${partLbl}).`);
        if (data.reference_images_dropped === true) anyRefDropped = true;
        if (refsForPart.length > 0 && data.reference_images_used === false) anyRefUnused = true;
        if (data.fallback_used === true) anyFallbackUsed = true;
        if (data.model) lastModelUsed = String(data.model);
        const partImageUrl = validateAndBuildImageDataUrl(data, `Scene ${partLbl}`);
        await verifyImageLoads(partImageUrl);

        if (pIdx === 0) {
          firstImageUrl = partImageUrl;
          newImageUpdates[key] = partImageUrl;
          try { await saveSceneImage(selectedProject.id, key, partImageUrl); } catch { /* ignore storage quota */ }
        }
        prevPartImageUrl = partImageUrl;
        if (partCount > 1) {
          const partKey = `${key}:part:${pIdx}`;
          newImageUpdates[partKey] = partImageUrl;
          try { await saveSceneImage(selectedProject.id, partKey, partImageUrl); } catch { /* ignore storage quota */ }
        }
      }

      setSceneImages(current => ({ ...current, ...newImageUpdates }));
      setSceneImageMeta(current => ({
        ...current,
        [key]: {
          reference_images_used: refsExpected ? !anyRefUnused && !anyRefDropped : null,
          reference_images_dropped: anyRefDropped,
          fallback_used: anyFallbackUsed,
          model: lastModelUsed,
          seed: projectSeed,
        },
      }));
      if (driveStatus?.connected) loadDriveStatusAndAssets();
      return firstImageUrl;
    } catch (error) {
      setImageError(error.message || "Could not generate this scene image.");
      return "";
    } finally { setImageBusy(""); }
  }

  function computeAutoClipPlanPreview(mode = storyProductionMode, durationSec = storyTargetDuration, scenesVal = storySceneCount) {
    const isDoc = mode === "documentary";
    const dur = Math.max(20, Math.min(MAX_STORY_DURATION_SEC, Number(durationSec) || (isDoc ? 240 : 45)));
    const aspect = isDoc ? "16:9 Landscape" : "9:16 Vertical";
    const dims = isDoc ? "1920×1080" : "1080×1920";
    let clips;
    if (String(scenesVal) !== "auto" && Number(scenesVal) >= 3) {
      clips = Math.round(Number(scenesVal));
    } else if (!isDoc) {
      clips = Math.max(5, Math.min(20, Math.round(dur / (dur >= 90 ? 9 : 7.5))));
    } else if (dur <= 150) {
      clips = Math.max(11, Math.min(14, Math.round(dur / 10)));
    } else if (dur <= 210) {
      clips = Math.max(14, Math.min(18, Math.round(dur / 11)));
    } else if (dur <= 360) {
      clips = Math.max(22, Math.min(30, Math.round(dur / 10.5)));
    } else {
      clips = Math.max(35, Math.min(45, Math.round(dur / 12.5)));
    }
    const avgSec = Math.max(4, Math.round((dur / clips) * 10) / 10);
    const durLabel = dur >= 60 ? `${Math.round((dur / 60) * 10) / 10} min` : `${dur}s`;
    const prefix = String(scenesVal) === "auto" ? "Auto Plan" : "Custom Plan";
    const tail = isDoc ? `${durLabel} Documentary · 5 Chapters` : `${durLabel} Shorts · 3–5s Hook First`;
    return {
      isDoc,
      aspectRatio: isDoc ? "16:9" : "9:16",
      clips,
      avgSec,
      badge: `${prefix}: ${aspect} (${dims}) · ~${clips} Clips · ~${avgSec}s/clip (${tail})`,
    };
  }

  async function generateOnePromptStoryboard(event) {
    event?.preventDefault();
    if (!storyPrompt.trim() || storyBusy) return;
    setStoryBusy(true);
    setStoryError("");
    setPlanError("");
    setImageError("");
    setAnimationError("");
    const preview = computeAutoClipPlanPreview();
    try {
      const response = await studioFetch(`${API}/api/storyboard/generate-story`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: storyPrompt.trim(),
          production_mode: storyProductionMode,
          scenes: storySceneCount === "auto" ? "auto" : Number(storySceneCount),
          scene_count: storySceneCount === "auto" ? "auto" : Number(storySceneCount),
          target_duration_seconds: Math.max(20, Math.min(MAX_STORY_DURATION_SEC, Number(storyTargetDuration) || (preview.isDoc ? 240 : 45))),
          story_driven: preview.isDoc || Number(storyTargetDuration) >= 90 || storySceneCount === "auto",
          visual_style: storyVisualStyle,
          voice_preset: storyVoicePreset,
          format: preview.isDoc ? "youtube" : "reel",
          aspect_ratio: preview.aspectRatio,
          language: "Hindi",
          save_project: true,
        }),
      });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(data.detail || "Could not generate full storyboard.");
      if (data.project) {
        setSelectedProject(data.project);
        setProjects(curr => [data.project, ...curr.filter(p => p.id !== data.project.id)]);
      }
      setSelectedPlan(data.plan || { title: data.title, hook: data.hook, full_narration: data.full_narration, aspect_ratio: data.aspect_ratio || preview.aspectRatio, auto_plan: data.auto_plan, scenes: data.scenes });
      setDefaultSceneStyle(storyVisualStyle);
      setCanvaPreset(data.canva_preset || (preview.isDoc ? "thumbnail" : "shorts"));
      const voiceMap = {
        male_hindi: "Charon",
        female_hindi: "Aoede",
        toddler_boy: "hindi_toddler_boy_3_4",
        toddler_girl: "hindi_toddler_girl_2",
      };
      if (voiceMap[storyVoicePreset]) setProjectVoiceChoice(voiceMap[storyVoicePreset]);
      setSceneImages({});
      setSceneAudios({});
      setAnimatedClips({});
      setVoiceoverUrl("");
      setCharacterVoices({});
      setPlanDirty(false);
    } catch (err) {
      setStoryError(err.message || "One-Prompt Storyboard generation failed.");
    } finally {
      setStoryBusy(false);
    }
  }

  function resolveVoiceForScene(scene) {
    const bibles = Array.isArray(selectedPlan?.character_bibles) ? selectedPlan.character_bibles : [];
    const dialogueText = String(scene?.dialogue_hindi ?? scene?.narration ?? "").trim();
    const explicitCharId = String(scene?.speaker_character_id || "").trim();

    const byId = id => bibles.find(c => String(c.character_id || "") === id);
    let pickedChar = null;
    let chosenVoiceId = "";

    if (explicitCharId === "narrator") {
      chosenVoiceId = projectVoiceChoice;
    } else if (explicitCharId && byId(explicitCharId)) {
      pickedChar = byId(explicitCharId);
      chosenVoiceId = characterVoices[explicitCharId] || "";
    } else {
      // Auto-match speaker prefix in dialogue (e.g. "कृष्ण:", "सुदामा:", "Krishna:")
      const prefixMatch = dialogueText.match(/^([^:：\n]{1,40})[:：]/);
      if (prefixMatch) {
        const prefixLow = prefixMatch[1].trim().toLowerCase();
        const prefixedChar = bibles.find(c => {
          const cidLow = String(c.character_id || "").toLowerCase();
          const cnameLow = String(c.display_name || "").toLowerCase();
          const nameTokens = cnameLow.split(/[\s,()/]+/).filter(t => t.length >= 2);
          return (
            (cnameLow && (prefixLow.includes(cnameLow) || cnameLow.includes(prefixLow))) ||
            (cidLow && prefixLow.includes(cidLow.replace(/-/g, " "))) ||
            nameTokens.some(t => prefixLow.includes(t))
          );
        });
        if (prefixedChar) {
          pickedChar = prefixedChar;
          chosenVoiceId = characterVoices[prefixedChar.character_id] || "";
        }
      }
      // Fallback: if scene matches a single character (or first overridden character in scene)
      if (!chosenVoiceId && bibles.length) {
        const sceneChars = matchCharactersForScene(scene);
        const overridden = sceneChars.find(c => Boolean(characterVoices[c.character_id]));
        if (overridden) {
          pickedChar = overridden;
          chosenVoiceId = characterVoices[overridden.character_id];
        } else if (!pickedChar && sceneChars.length === 1) {
          pickedChar = sceneChars[0];
        }
      }
    }

    const usedFallback = !chosenVoiceId;
    const effectiveVoiceId = chosenVoiceId || projectVoiceChoice || "Charon";
    const opt = PROJECT_VOICE_OPTIONS.find(v => v.id === effectiveVoiceId) || PROJECT_VOICE_OPTIONS[0];
    const isToddler = Boolean(opt?.presetId);
    const voicePreset = opt?.presetId === "hindi_toddler_boy_3_4"
      ? "toddler_boy"
      : opt?.presetId === "hindi_toddler_girl_2"
        ? "toddler_girl"
        : (opt?.id === "Aoede" || opt?.id === "Gacrux")
          ? "female_hindi"
          : "male_hindi";

    return {
      voiceId: effectiveVoiceId,
      voice: isToddler ? "" : effectiveVoiceId,
      preset_id: opt?.presetId || "",
      toddler_articulation: isToddler,
      voice_preset: voicePreset,
      label: opt?.label || effectiveVoiceId,
      speakerName: pickedChar?.display_name || "Narrator",
      usedFallback,
    };
  }

  async function generateSceneAudio(scene, projectOverride = selectedProject) {
    const proj = projectOverride || selectedProject;
    const textVal = String(scene?.dialogue_hindi ?? scene?.narration ?? "").trim();
    if (!proj || !textVal) return "";
    const key = String(scene.scene_number);
    setSceneAudioBusy(key);
    setVoiceError("");
    try {
      const resolvedVoice = resolveVoiceForScene(scene);
      const response = await studioFetch(`${API}/api/voiceover/gemini`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: textVal,
          language: proj.language || "Hindi",
          voice: resolvedVoice.voice || undefined,
          preset_id: resolvedVoice.preset_id || undefined,
          toddler_articulation: resolvedVoice.toddler_articulation,
          voice_preset: resolvedVoice.voice_preset,
          project_id: proj.id,
          project_title: proj.title,
          scene_number: scene.scene_number,
        }),
      });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(data.detail || "Scene Hindi audio generation failed.");
      const dataUrl = `data:${data.mime_type || "audio/wav"};base64,${data.audio_data}`;
      const voiceOverDurationSec = await measureAudioDataUrlDurationSec(dataUrl);
      const meta = {
        provider: data.provider,
        model: data.model,
        voice: data.voice || resolvedVoice.voiceId,
        voiceLabel: resolvedVoice.label,
        speakerName: resolvedVoice.speakerName,
        mimeType: data.mime_type || "audio/wav",
        voiceOverDurationSec: voiceOverDurationSec > 0 ? voiceOverDurationSec : null,
      };
      setSceneAudios(curr => ({ ...curr, [key]: { dataUrl, metadata: meta } }));
      if (voiceOverDurationSec > 0) {
        const recomputed = computeVoSubClipPlan(voiceOverDurationSec, scene.duration_sec || 5, 5.5, scene.scene_number);
        setSelectedPlan(curr => {
          if (!curr?.scenes) return curr;
          return {
            ...curr,
            scenes: curr.scenes.map(sc => {
              if (Number(sc.scene_number) !== Number(scene.scene_number)) return sc;
              // Always clear stale 4.0s (Override) whenever VO audio changes so total length >= vo_sec
              return {
                ...sc,
                vo_duration_sec: voiceOverDurationSec,
                anim_duration_override: false,
                anim_duration_seconds: recomputed.perClipSec,
                anim_part_labels: recomputed.partLabels,
                anim_total_duration_sec: recomputed.totalAnimSec,
              };
            }),
          };
        });
        setPlanDirty(true);
      }
      try { await saveSceneAudio(proj.id, key, dataUrl, meta); } catch { /* ignore storage quota */ }
      if (driveStatus?.connected) loadDriveStatusAndAssets();
      return dataUrl;
    } catch (err) {
      setVoiceError(err.message || "Could not generate scene Hindi audio.");
      return "";
    } finally {
      setSceneAudioBusy("");
    }
  }

  async function downloadSceneAudio(scene) {
    const key = String(scene.scene_number);
    const rec = sceneAudios[key];
    if (!rec?.dataUrl) return;
    const ext = (rec.metadata?.mimeType || "").includes("mpeg") || rec.dataUrl.includes("audio/mpeg") ? "mp3" : "wav";
    await exportMediaFile({
      dataUrl: rec.dataUrl,
      fileName: buildDescriptiveFileName({
        prefix: "SceneAudio",
        title: `${selectedProject?.title || "Story"}_Scene${String(scene.scene_number).padStart(2, "0")}`,
        fallback: `Scene${key}`,
        ext,
      }),
      title: `Scene ${scene.scene_number} Hindi Audio`,
    });
  }

  async function generateAllSceneImages() {
    if (!selectedPlan?.scenes?.length || batchBusy) return;
    setBatchBusy(true); setImageError("");
    try {
      const sheetsReady = await generateCharacterSheets();
      if (!sheetsReady) return;
      // React state updates are asynchronous; reload IndexedDB so the freshly
      // created character references are available in this same batch.
      const availableImages = await loadProjectImages(selectedProject.id);
      setSceneImages(availableImages);
      for (const scene of sortScenesByIndex(selectedPlan.scenes)) {
        const key = String(scene.scene_number);
        if (isValidImageDataUrl(availableImages[key])) continue;
        const ok = await generateSceneImage(scene, availableImages);
        if (!ok) break;
        availableImages[key] = ok;
      }
    } finally { setBatchBusy(false); }
  }

  async function animateAllApprovedImages(onlyFailed = false) {
    if (!selectedProject || !selectedPlan?.scenes?.length || batchAnimateBusy) return;
    const orderedScenes = sortScenesByIndex(selectedPlan.scenes);
    const targets = orderedScenes.filter(sc => {
      const k = normalizeSceneKey(sc.scene_number);
      const hasImg = isValidImageDataUrl(lookupBySceneKey(sceneImages, k));
      const isApproved = !imageApprovalGate || lookupBySceneKey(approvedImages, k) === true;
      const audRec = lookupBySceneKey(sceneAudios, k);
      const voDur = Number(sc.vo_duration_sec || audRec?.metadata?.voiceOverDurationSec || 0);
      const sp = !sc.anim_duration_override && voDur > 5.0
        ? computeVoSubClipPlan(voDur, sc.duration_sec || sc.duration_seconds || 5, 5.5, k)
        : null;
      const existingClip = lookupBySceneKey(animatedClips, k);
      const isDone = isClipComplete(existingClip, sp ? sp.clipCount : 1);
      if (!hasImg || !isApproved) return false;
      if (onlyFailed) {
        return !isDone && (batchClipProgress[k]?.status === "error" || Boolean(existingClip?.metadata?.partial));
      }
      return !isDone;
    });
    if (!targets.length) return;

    setBatchAnimateBusy(true);
    setAnimationError("");
    setBatchClipProgress(curr => {
      const next = { ...curr };
      targets.forEach(sc => {
        const k = normalizeSceneKey(sc.scene_number);
        next[k] = { ...(curr[k] || {}), status: "queued", error: "" };
      });
      return next;
    });

    const concurrency = Math.max(1, Math.min(2, Number(batchAnimateConcurrency) || 2));
    let cursor = 0;

    async function worker() {
      while (cursor < targets.length) {
        const idx = cursor;
        cursor += 1;
        const sc = targets[idx];
        const k = normalizeSceneKey(sc.scene_number);
        setBatchClipProgress(curr => ({ ...curr, [k]: { ...(curr[k] || {}), status: "running", error: "" } }));
        try {
          const videoUrl = await generateSceneVideoSmart(sc, null, null, { isBatch: true });
          if (videoUrl) {
            setBatchClipProgress(curr => ({ ...curr, [k]: { ...(curr[k] || {}), status: "done", error: "" } }));
          } else {
            setBatchClipProgress(curr => ({
              ...curr,
              [k]: {
                ...(curr[k] || {}),
                status: "error",
                error: curr[k]?.error || "Incomplete — tap Retry",
              },
            }));
          }
        } catch (err) {
          setBatchClipProgress(curr => ({ ...curr, [k]: { ...(curr[k] || {}), status: "error", error: err?.message || "Failed" } }));
        }
      }
    }

    try {
      await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));
    } finally {
      setBatchAnimateBusy(false);
    }
  }

  async function downloadSceneImage(scene) {
    const imageUrl = sceneImages[String(scene.scene_number)];
    if (!imageUrl) return;
    await exportMediaFile({
      dataUrl: imageUrl,
      fileName: buildDescriptiveFileName({
        prefix: "Project",
        title: `${selectedProject?.title || "Scene"}_Scene${String(scene.scene_number).padStart(2, "0")}`,
        fallback: `Scene${String(scene.scene_number).padStart(2, "0")}`,
        ext: "png",
      }),
      title: `Scene ${scene.scene_number}`,
    });
  }

  async function animateScene(scene, imagesOverride = null, options = {}) {
    const sceneNumber = normalizeSceneKey(scene?.scene_number);
    const imgMap = imagesOverride || sceneImages;
    const imgSrc = lookupBySceneKey(imgMap, sceneNumber);
    const motion = scene?.animation_prompt || scene?.motion_prompt || "subtle cinematic devotional camera push-in";
    if (!selectedProject || !sceneNumber) return "";
    if (!imgSrc) {
      const msg = `Generate Scene ${sceneNumber} image first before animating.`;
      setAnimationError(msg);
      setBatchClipProgress(curr => ({ ...curr, [sceneNumber]: { ...(curr[sceneNumber] || {}), status: "error", error: msg } }));
      return "";
    }
    const isBatch = Boolean(options?.isBatch);
    const onlyPartIndex = Number.isInteger(options?.onlyPartIndex) ? options.onlyPartIndex : null;
    if (!isBatch) {
      setAnimationBusy(sceneNumber);
      setAnimationStatusText("Queueing ZeroGPU animation job...");
    }
    setBatchClipProgress(curr => ({
      ...curr,
      [sceneNumber]: {
        ...(curr[sceneNumber] || {}),
        status: "running",
        error: "",
        progressMessage: "Queueing ZeroGPU animation job...",
      },
    }));
    setAnimationError("");
    try {
      const audRec = lookupBySceneKey(sceneAudios, sceneNumber);
      const voDurSec = Number(scene.vo_duration_sec || audRec?.metadata?.voiceOverDurationSec || 0);
      const isManualOverride = Boolean(scene.anim_duration_override);
      const fallbackDur = Math.max(2.0, Math.min(6.0, Number(scene.anim_duration_seconds) || 4.0));
      const splitPlan = !isManualOverride && voDurSec > 5.0 ? computeVoSubClipPlan(voDurSec, fallbackDur, 5.5, sceneNumber) : null;
      const syncedSingleDur = !isManualOverride && voDurSec > 0 && voDurSec <= 5.0
        ? Math.max(2.0, Math.min(5.0, Math.ceil(voDurSec * 10) / 10))
        : fallbackDur;
      const requestedDur = splitPlan ? splitPlan.perClipSec : syncedSingleDur;
      const aspectRatioVal = scene.aspect_ratio || selectedPlan?.aspect_ratio || (selectedProject.format === "reel" ? "9:16" : "16:9");
      const beats = splitPlan ? buildPartWiseBeats(scene, splitPlan, aspectRatioVal) : null;
      const anatomyLock = `strict consistent anatomy with exactly two arms and five fingers per hand, uncropped ${aspectRatioVal} headroom and full-frame balance`;
      const cameraAngleVal = String(scene.camera_angle || `full-body ${aspectRatioVal} eye-level wide`).trim();
      const subjectCountVal = Math.max(1, Number(scene.subject_count) || (Array.isArray(scene.character_ids) && scene.character_ids.length) || 1);
      const negativePromptVal = String(scene.negative_prompt || DEFAULT_VIDEO_NEGATIVE_PROMPT).trim();
      const basePayload = {
        image_data: imgSrc,
        motion_prompt: `${motion}. Natural breathing, wind-flowing hair and garments, drifting atmospheric particles and subtle facial life with smooth parallax motion. ${anatomyLock}.`,
        aspect_ratio: aspectRatioVal,
        camera_motion: scene.camera_motion || "dolly_push_in",
        camera_angle: cameraAngleVal,
        subject_count: subjectCountVal,
        negative_prompt: negativePromptVal,
        video_engine: projectVideoEngine,
        duration_seconds: requestedDur,
        fps: Number(scene.anim_fps) || 24,
        motion_strength: Number(scene.motion_strength) || 0.65,
        seed: 42
      };
      const existingClip = lookupBySceneKey(animatedClips, sceneNumber);
      const existingSubClips = Array.isArray(options?.existingSubClips)
        ? options.existingSubClips
        : (Array.isArray(existingClip?.metadata?.sub_clips) ? existingClip.metadata.sub_clips : []);

      const partImages = splitPlan
        ? splitPlan.clipDurations.map((_, pIdx) => {
            const distinct = imgMap[getPartKey(sceneNumber, pIdx)];
            return isValidImageDataUrl(distinct) ? distinct : (pIdx === 0 ? imgSrc : "");
          })
        : [imgSrc];
      const partMotionPrompts = splitPlan
        ? splitPlan.clipDurations.map((__, pIdx) => {
            const pLbl = splitPlan.partLabels[pIdx];
            const specPart = Array.isArray(scene.animation_parts)
              ? (scene.animation_parts.find(ap => normalizePartLabel(ap?.part_label, sceneNumber, pIdx, splitPlan.clipCount) === pLbl) || scene.animation_parts[pIdx])
              : null;
            return specPart?.motion_prompt || beats.partMotionPrompts[pIdx];
          })
        : [];
      const handleProgress = jobUpdate => {
        const msg = jobUpdate.progress_message || jobUpdate.status || "Animating...";
        if (!isBatch) setAnimationStatusText(msg);
        setBatchClipProgress(curr => ({
          ...curr,
          [sceneNumber]: { ...(curr[sceneNumber] || {}), status: "running", progressMessage: msg },
        }));
      };
      const handlePartStatus = (partIndex, partLabel, pStatus, info = {}) => {
        const normLbl = normalizePartLabel(partLabel, sceneNumber, partIndex, splitPlan?.clipCount || 1);
        setBatchClipProgress(curr => {
          const prev = curr[sceneNumber] || {};
          const prevParts = prev.parts || {};
          return {
            ...curr,
            [sceneNumber]: {
              ...prev,
              parts: {
                ...prevParts,
                [normLbl]: { status: pStatus, error: info.error || "", reused: Boolean(info.reused) },
              },
            },
          };
        });
      };

      const data = splitPlan
        ? await submitAndPollChainedAnimationJob(
            `${API}/api/projects/${selectedProject.id}/scenes/${sceneNumber}/animate`,
            { ...basePayload, scene_number: Number(sceneNumber) },
            API,
            splitPlan.clipDurations,
            handleProgress,
            {
              partLabels: splitPlan.partLabels,
              partMotionPrompts,
              partNarrations: beats.partNarrations,
              partImages,
              existingSubClips,
              onlyPartIndex,
              onPartStatus: handlePartStatus,
              maxAttempts: 3,
            },
          )
        : await submitAndPollAnimationJob(
            `${API}/api/projects/${selectedProject.id}/scenes/${sceneNumber}/animate`,
            { ...basePayload, scene_number: Number(sceneNumber), part_label: sceneNumber },
            API,
            handleProgress,
            { maxAttempts: 3 },
          );
      const videoUrl = data.videoDataUrl || (data.video_data ? `data:${data.mime_type || "video/mp4"};base64,${data.video_data}` : "");
      const record = {
        dataUrl: videoUrl,
        metadata: {
          provider: data.provider,
          model: data.model,
          duration_seconds: data.duration_seconds,
          fps: data.fps,
          resolution_note: data.resolution_note,
          auto_split: Boolean(data.auto_split),
          partial: false,
          expected_part_count: data.expected_part_count || (splitPlan ? splitPlan.clipCount : 1),
          sub_clip_count: data.sub_clip_count || 1,
          sub_clip_durations: data.sub_clip_durations || [Number(data.duration_seconds) || requestedDur],
          sub_clips: Array.isArray(data.sub_clips) ? data.sub_clips : undefined,
        },
      };
      if (data.videoBlobUrl && data.videoBlobUrl.startsWith("blob:")) {
        try { URL.revokeObjectURL(data.videoBlobUrl); } catch {}
      }
      await saveSceneVideo(selectedProject.id, sceneNumber, videoUrl, record.metadata);
      setAnimatedClips(current => ({ ...current, [sceneNumber]: record }));
      setBatchClipProgress(curr => ({
        ...curr,
        [sceneNumber]: { ...(curr[sceneNumber] || {}), status: "done", error: "", progressMessage: "" },
      }));
      if (driveStatus?.connected) loadDriveStatusAndAssets();
      return videoUrl;
    } catch (error) {
      // Preserve completed sub-clips (e.g., 1A) when a later part (e.g., 1B) fails
      if (Array.isArray(error?.partialSubClips) && error.partialSubClips.length) {
        const partialSubs = error.partialSubClips;
        const partialRecord = {
          dataUrl: partialSubs[0].dataUrl,
          metadata: {
            partial: true,
            auto_split: true,
            expected_part_count: error.expectedPartCount || partialSubs.length + 1,
            sub_clip_count: partialSubs.length,
            sub_clip_durations: error.subClipDurations || [],
            sub_clips: partialSubs,
            duration_seconds: Number(partialSubs.reduce((a, b) => a + (Number(b.duration_seconds) || 0), 0).toFixed(1)),
            resolution_note: `Partial (${partialSubs.length}/${error.expectedPartCount || "?"}) — tap Retry ${error.failedPartLabel || "missing part"}`,
          },
        };
        try { await saveSceneVideo(selectedProject.id, sceneNumber, partialRecord.dataUrl, partialRecord.metadata); } catch {}
        setAnimatedClips(current => ({ ...current, [sceneNumber]: partialRecord }));
      }
      const errMsg = error?.message || "The free AI video queue is unavailable. Your still image is safe.";
      setAnimationError(errMsg);
      setBatchClipProgress(curr => ({
        ...curr,
        [sceneNumber]: { ...(curr[sceneNumber] || {}), status: "error", error: errMsg, progressMessage: "" },
      }));
      return "";
    } finally {
      if (!isBatch) {
        setAnimationBusy("");
        setAnimationStatusText("");
      }
    }
  }

  async function generateSceneVideoSmart(scene, imagesOverride = null, audiosOverride = null, options = {}) {
    if (!selectedProject) return "";
    const sceneKey = normalizeSceneKey(scene?.scene_number);
    const imgSrc = lookupBySceneKey(imagesOverride || sceneImages, sceneKey);
    if (!imgSrc) {
      const msg = `Generate Scene ${sceneKey} image first before creating video.`;
      setAnimationError(msg);
      setBatchClipProgress(curr => ({ ...curr, [sceneKey]: { ...(curr[sceneKey] || {}), status: "error", error: msg } }));
      return "";
    }
    if (!scene.has_lip_sync) {
      return animateScene(scene, imagesOverride, options);
    }

    const isBatch = Boolean(options?.isBatch);
    let audioSrc = lookupBySceneKey(audiosOverride || sceneAudios, sceneKey)?.dataUrl || "";
    if (!audioSrc) {
      audioSrc = await generateSceneAudio(scene, selectedProject);
      if (!audioSrc) {
        const msg = `Could not generate Hindi audio for Scene ${sceneKey} lip-sync.`;
        setAnimationError(msg);
        setBatchClipProgress(curr => ({ ...curr, [sceneKey]: { ...(curr[sceneKey] || {}), status: "error", error: msg } }));
        return "";
      }
    }

    if (!isBatch) {
      setAnimationBusy(sceneKey);
      setAnimationStatusText("Queueing ZeroGPU Lip-Sync job...");
    }
    setBatchClipProgress(curr => ({
      ...curr,
      [sceneKey]: { ...(curr[sceneKey] || {}), status: "running", error: "", progressMessage: "Queueing Lip-Sync..." },
    }));
    setAnimationError("");
    try {
      const data = await submitAndPollAnimationJob(
        `${API}/api/studio/lipsync`,
        {
          image_data: imgSrc,
          audio_data: audioSrc,
          project_id: selectedProject.id,
          scene_number: Number(sceneKey) || scene.scene_number,
          seed: 420,
        },
        API,
        jobUpdate => {
          const msg = jobUpdate.progress_message || jobUpdate.status || "Lip-syncing...";
          if (!isBatch) setAnimationStatusText(msg);
          setBatchClipProgress(curr => ({ ...curr, [sceneKey]: { ...(curr[sceneKey] || {}), status: "running", progressMessage: msg } }));
        },
        { maxAttempts: 3 },
      );
      const videoUrl = data.videoDataUrl || (data.video_data ? `data:${data.mime_type || "video/mp4"};base64,${data.video_data}` : "");
      const record = {
        dataUrl: videoUrl,
        metadata: {
          provider: data.provider || "ZeroGPU Lip-Sync",
          model: data.model || "EchoMimic",
          duration_seconds: data.duration_seconds || scene.duration_seconds || 5,
          fps: data.fps || 24,
          has_lip_sync: true,
          partial: false,
          expected_part_count: 1,
        },
      };
      if (data.videoBlobUrl && data.videoBlobUrl.startsWith("blob:")) {
        try { URL.revokeObjectURL(data.videoBlobUrl); } catch {}
      }
      await saveSceneVideo(selectedProject.id, sceneKey, videoUrl, record.metadata);
      setAnimatedClips(current => ({ ...current, [sceneKey]: record }));
      setBatchClipProgress(curr => ({ ...curr, [sceneKey]: { ...(curr[sceneKey] || {}), status: "done", error: "", progressMessage: "" } }));
      if (driveStatus?.connected) loadDriveStatusAndAssets();
      return videoUrl;
    } catch (error) {
      const msg = error?.message || "ZeroGPU Lip-Sync failed. Your image and Hindi audio remain saved.";
      setAnimationError(msg);
      setBatchClipProgress(curr => ({ ...curr, [sceneKey]: { ...(curr[sceneKey] || {}), status: "error", error: msg, progressMessage: "" } }));
      return "";
    } finally {
      if (!isBatch) {
        setAnimationBusy("");
        setAnimationStatusText("");
      }
    }
  }

  async function generateAllScenesPipeline({ includeVideo = true } = {}) {
    if (!selectedProject || !selectedPlan?.scenes?.length || allScenesBatchBusy) return;
    
    // Fix 2: Pre-flight batch summary
    const total = selectedPlan.scenes.length;
    const readySlots = hfTokenStatus.ready_count || 0;
    const estimatedDuration = includeVideo 
      ? `~${Math.ceil(total * 2.5)} min (image + video per scene)`
      : `~${Math.ceil(total * 0.5)} min (image + audio only)`;
    
    setBatchSummary({
      sceneCount: total,
      readySlots,
      estimatedDuration,
      includeVideo,
    });
    
    const proceed = window.confirm(
      `Batch Generation Summary:\n\n` +
      `• Scenes: ${total}\n` +
      `• Ready HF Tokens: ${readySlots}\n` +
      `• Est. Duration: ${estimatedDuration}\n` +
      `• Mode: ${includeVideo ? 'Images + Audio + Video' : 'Images + Audio (Video Skipped)'}\n\n` +
      `Continue with batch generation?`
    );
    
    if (!proceed) {
      setBatchSummary(null);
      return;
    }
    
    setAllScenesBatchBusy(true);
    setImageError("");
    setVoiceError("");
    setAnimationError("");
    
    try {
      if (selectedPlan?.character_bibles?.length) {
        setAllScenesBatchStatus("Preparing character reference sheets…");
        await generateCharacterSheets();
      }
      const workingImages = await loadProjectImages(selectedProject.id);
      setSceneImages(workingImages);
      const workingAudios = { ...sceneAudios };
      
      // Fix 2: Per-scene retry isolation
      const results = { success: 0, imageFailures: [], audioFailures: [], videoFailures: [] };
      
      const orderedScenes = sortScenesByIndex(selectedPlan.scenes);
      for (let i = 0; i < orderedScenes.length; i += 1) {
        const scene = orderedScenes[i];
        const key = String(scene.scene_number);
        
        try {
          if (!isValidImageDataUrl(workingImages[key])) {
            setAllScenesBatchStatus(`Scene ${i + 1}/${total}: Generating image…`);
            const img = await generateSceneImage(scene, workingImages);
            if (img) {
              workingImages[key] = img;
              // Fix 3: Mark image as unapproved initially
              if (imageApprovalGate) {
                setApprovedImages(curr => ({ ...curr, [key]: false }));
              }
            } else {
              results.imageFailures.push(scene.scene_number);
            }
          }
          
          if (!workingAudios[key]?.dataUrl && (scene.dialogue_hindi || scene.narration)) {
            setAllScenesBatchStatus(`Scene ${i + 1}/${total}: Generating Hindi voiceover…`);
            const aud = await generateSceneAudio(scene, selectedProject);
            if (aud) {
              workingAudios[key] = { dataUrl: aud };
            } else {
              results.audioFailures.push(scene.scene_number);
            }
          }
          
          // Fix 3: Image approval gate - only generate video if approved or gate disabled
          const isApproved = !imageApprovalGate || approvedImages[key] === true;
          if (includeVideo && workingImages[key] && !animatedClips[key]?.dataUrl && isApproved) {
            setAllScenesBatchStatus(
              `Scene ${i + 1}/${total}: Generating ${scene.has_lip_sync ? "Lip-Sync" : "I2V AI"} video…`
            );
            try {
              await generateSceneVideoSmart(scene, workingImages, workingAudios);
              results.success += 1;
            } catch (err) {
              results.videoFailures.push(scene.scene_number);
              console.error(`Scene ${scene.scene_number} video failed:`, err);
              // Continue to next scene instead of breaking entire batch
            }
          } else if (!isApproved && includeVideo) {
            setAllScenesBatchStatus(`Scene ${i + 1}/${total}: Skipped (awaiting image approval)`);
          } else {
            results.success += 1;
          }
        } catch (err) {
          console.error(`Scene ${scene.scene_number} pipeline failed:`, err);
          // Continue to next scene
        }
      }
      
      if (driveStatus?.connected) await loadDriveStatusAndAssets();
      loadHfTokenStatus();
      
      const failureSummary = [
        results.imageFailures.length ? `Image failures: scenes ${results.imageFailures.join(', ')}` : '',
        results.audioFailures.length ? `Audio failures: scenes ${results.audioFailures.join(', ')}` : '',
        results.videoFailures.length ? `Video failures: scenes ${results.videoFailures.join(', ')}` : '',
      ].filter(Boolean).join(' | ');
      
      setAllScenesBatchStatus(
        includeVideo
          ? `Completed ${results.success}/${total} scene(s).${failureSummary ? ' ' + failureSummary : ''}`
          : `Completed images & Hindi audio for ${total} scene(s) (ZeroGPU video skipped).`
      );
      window.setTimeout(() => {
        setAllScenesBatchStatus("");
        setBatchSummary(null);
      }, 6500);
    } finally {
      setAllScenesBatchBusy(false);
    }
  }

  async function downloadAnimatedClip(sceneNumber) {
    const clip = animatedClips[String(sceneNumber)];
    if (!clip?.dataUrl) return;
    await exportMediaFile({
      dataUrl: clip.dataUrl,
      fileName: buildDescriptiveFileName({
        prefix: "Project",
        title: `${selectedProject?.title || "Clip"}_Scene${String(sceneNumber).padStart(2, "0")}_Motion`,
        fallback: `Scene${String(sceneNumber).padStart(2, "0")}`,
        ext: "mp4",
      }),
      title: `Animated Scene ${sceneNumber}`,
    });
  }

  async function generateVoiceover() {
    if (!selectedProject || !selectedPlan?.full_narration?.trim()) return;
    setVoiceBusy(true); setVoiceError("");
    try {
      const selectedVoiceOpt = PROJECT_VOICE_OPTIONS.find(v => v.id === projectVoiceChoice);
      const isToddler = Boolean(selectedVoiceOpt?.presetId);
      const response = await studioFetch(API + "/api/projects/" + selectedProject.id + "/voiceover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: selectedPlan.full_narration,
          language: selectedProject.language,
          voice: selectedVoiceOpt?.presetId ? "Puck" : projectVoiceChoice,
          preset_id: selectedVoiceOpt?.presetId || "",
          toddler_articulation: isToddler,
        }),
      });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(data.detail || "Voiceover generation failed.");
      const url = "data:" + data.mime_type + ";base64," + data.audio_data;
      setVoiceoverUrl(url);
      try { await saveVoiceover(selectedProject.id, url); } catch { setVoiceError("Voiceover generated, but browser storage is full. Download the WAV to keep it."); }
    } catch (error) { setVoiceError(error.message || "Could not generate the voiceover."); }
    finally { setVoiceBusy(false); }
  }
  async function downloadVoiceover() {
    if (!voiceoverUrl) return;
    const selectedOpt = PROJECT_VOICE_OPTIONS.find(v => v.id === projectVoiceChoice);
    const prefix = selectedOpt?.presetId === "hindi_toddler_boy_3_4"
      ? "Aarav_ToddlerBoy"
      : selectedOpt?.presetId === "hindi_toddler_girl_2"
        ? "Ananya_ToddlerGirl"
        : "Project";
    await exportMediaFile({
      dataUrl: voiceoverUrl,
      fileName: buildDescriptiveFileName({
        prefix,
        title: selectedOpt?.presetId ? "" : `${selectedProject?.title || "Narration"}_Narration`,
        fallback: "Narration",
        ext: "wav",
      }),
      title: "Project Narration",
    });
  }
  async function renderCinematicDraft() {
    const scenes = sortScenesByIndex(selectedPlan?.scenes || []).filter(scene => {
      const num = String(scene.scene_number);
      return Boolean(isValidMediaDataOrUrl(animatedClips[num]?.dataUrl) || isValidImageDataUrl(sceneImages[num]));
    });
    if (!scenes.length) { setRenderError("Generate at least one scene image or AI animation before rendering."); return; }
    if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) { setRenderError("This browser does not support video export. Try the latest Chrome on desktop."); return; }
    setRenderBusy(true); setRenderProgress(0); setRenderError("");
    let stream;
    const videoElementsToCleanup = [];
    try {
      const width = selectedProject.format === "reel" ? 720 : 1280;
      const height = selectedProject.format === "reel" ? 1280 : 720;
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext("2d");
      const loaded = await Promise.all(scenes.map(async scene => {
        const key = String(scene.scene_number);
        let img = null;
        if (sceneImages[key]) {
          img = await new Promise((resolve, reject) => {
            const el = new window.Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error("A scene image could not be loaded."));
            el.src = sceneImages[key];
          });
        }
        const clipRec = animatedClips[key];
        const rawSubUrls = Array.isArray(clipRec?.metadata?.sub_clips) && clipRec.metadata.sub_clips.length > 1
          ? clipRec.metadata.sub_clips.map(sc => sc?.dataUrl).filter(Boolean)
          : clipRec?.dataUrl
            ? [clipRec.dataUrl]
            : [];
        const loadVid = (src, shouldLoop) => new Promise(resolve => {
          const vid = document.createElement("video");
          vid.muted = true;
          vid.playsInline = true;
          vid.loop = shouldLoop;
          vid.preload = "auto";
          let settled = false;
          const done = result => {
            if (!settled) { settled = true; resolve(result); }
          };
          vid.onloadeddata = () => done(vid);
          vid.onerror = () => done(null);
          window.setTimeout(() => done(vid.readyState >= 2 ? vid : null), 5000);
          vid.src = src;
          vid.load();
        });
        const subVideos = [];
        for (const u of rawSubUrls) {
          const v = await loadVid(u, false);
          if (v) {
            subVideos.push(v);
            videoElementsToCleanup.push(v);
          }
        }
        const video = subVideos[0] || null;
        return { scene, img, video, subVideos, activeSubIdx: 0 };
      }));
      const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error("This browser has no supported WebM video encoder.");
      stream = canvas.captureStream(24);
      const hasPerSceneAudios = !voiceoverUrl && loaded.some(entry => Boolean(sceneAudios[String(entry.scene.scene_number)]?.dataUrl));
      let audioElement = null;
      let audioContext = null;
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if ((voiceoverUrl || hasPerSceneAudios || soundEffects.length) && !AudioContextClass) throw new Error("This browser cannot mix narration and sound effects. Use a recent Chrome browser.");
      let audioDestination = null;
      if (voiceoverUrl || hasPerSceneAudios || soundEffects.length) {
        audioContext = new AudioContextClass();
        await audioContext.resume();
        audioDestination = audioContext.createMediaStreamDestination();
        audioDestination.stream.getAudioTracks().forEach(track => stream.addTrack(track));
      }
      if (hasPerSceneAudios && audioContext) {
        for (const entry of loaded) {
          const rec = sceneAudios[String(entry.scene.scene_number)];
          if (!rec?.dataUrl) {
            entry.sceneAudioBuffer = null;
            continue;
          }
          try {
            const bytes = await (await fetch(rec.dataUrl)).arrayBuffer();
            entry.sceneAudioBuffer = await audioContext.decodeAudioData(bytes);
          } catch {
            entry.sceneAudioBuffer = null;
          }
        }
      }
      if (voiceoverUrl) {
        audioElement = new Audio(voiceoverUrl);
        audioElement.preload = "auto";
        await new Promise((resolve, reject) => {
          audioElement.oncanplaythrough = resolve;
          audioElement.onerror = () => reject(new Error("The saved voiceover could not be loaded for video assembly."));
          audioElement.load();
        });
        const source = audioContext.createMediaElementSource(audioElement);
        source.connect(audioDestination);
      }
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4000000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      const stopped = new Promise((resolve, reject) => {
        recorder.onstop = resolve;
        recorder.onerror = () => reject(new Error("Browser video recording failed."));
      });
      recorder.start(250);
      const effectSources = [];
      for (const effect of soundEffects) {
        try {
          const bytes = await (await fetch(effect.dataUrl)).arrayBuffer();
          const decoded = await audioContext.decodeAudioData(bytes);
          const source = audioContext.createBufferSource();
          const gain = audioContext.createGain();
          source.buffer = decoded;
          gain.gain.value = Math.max(0, Math.min(1, Number(effect.volume) || 0));
          source.connect(gain); gain.connect(audioDestination);
          source.start(audioContext.currentTime + Math.max(0, Number(effect.startSeconds) || 0));
          effectSources.push(source);
        } catch (error) {
          throw new Error("Could not load the sound effect “" + effect.name + "”. Remove it or add it again before rendering.");
        }
      }
      if (audioElement && audioContext) await audioElement.play();
      const plannedWeights = loaded.map(entry => Math.max(2.4, Number(entry.scene.duration_sec || entry.scene.duration_seconds) || 6));
      const weightSum = plannedWeights.reduce((acc, v) => acc + v, 0) || loaded.length;
      const totalMs = audioElement?.duration && Number.isFinite(audioElement.duration)
        ? Math.max(loaded.length * 2400, audioElement.duration * 1000)
        : weightSum * 1000;

      // Resolve Hindi or English full-sentence captions per scene if enabled.
      const englishCaptionByScene = {};
      if (captionLanguage === "english") {
        const toTranslate = loaded
          .map(entry => {
            const existingEn = String(entry.scene.caption_english || entry.scene.dialogue_english || "").trim();
            if (existingEn) {
              englishCaptionByScene[String(entry.scene.scene_number)] = existingEn;
              return null;
            }
            const raw = String(entry.scene.dialogue_hindi ?? entry.scene.narration ?? entry.scene.on_screen_text ?? "").trim();
            return raw ? { id: String(entry.scene.scene_number), text: raw } : null;
          })
          .filter(Boolean);
        if (toTranslate.length) {
          try {
            const capRes = await studioFetch(`${API}/api/captions/prepare`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                items: toTranslate,
                target_language: "English",
                caption_style: captionStyle === "dialogue" ? "dialogue" : "narration",
              }),
            });
            const capData = await safeParseJson(capRes);
            if (capRes.ok && Array.isArray(capData.items)) {
              capData.items.forEach(item => {
                if (item?.id && item?.text) englishCaptionByScene[String(item.id)] = String(item.text).trim();
              });
            }
          } catch {
            // Fall back smoothly if translation service is temporarily unreachable.
          }
        }
      }

      const CROSSFADE_MS = !autoTransitionsAndSfx || autoTransition === "none" ? 0 : 400;
      const AUDIO_LEAD_IN_SEC = 0.22;
      const AUDIO_TAIL_PAD_MS = 480;
      const sceneAudioSources = [];
      let prestartedVideoEntry = null;

      const drawEntryVisual = (targetEntry, targetT, alpha = 1, offsetX = 0) => {
        if (!targetEntry || alpha <= 0) return;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
        const activeVid = (targetEntry.subVideos && targetEntry.subVideos[targetEntry.activeSubIdx || 0]) || targetEntry.video;
        if (activeVid && activeVid.readyState >= 2 && activeVid.videoWidth > 0) {
          const vw = activeVid.videoWidth;
          const vh = activeVid.videoHeight;
          const vScale = Math.max(width / vw, height / vh);
          const dw = vw * vScale;
          const dh = vh * vScale;
          ctx.drawImage(activeVid, (width - dw) / 2 + offsetX, (height - dh) / 2, dw, dh);
        } else if (targetEntry.img) {
          const img = targetEntry.img;
          const scale = Math.max(width / img.width, height / img.height) * (1.02 + 0.08 * targetT);
          const dw = img.width * scale, dh = img.height * scale;
          ctx.drawImage(img, (width - dw) / 2 - (targetT - 0.5) * 24 + offsetX, (height - dh) / 2, dw, dh);
        }
        ctx.restore();
      };

      try {
        for (let index = 0; index < loaded.length; index++) {
          const entry = loaded[index];
          const nextEntry = index + 1 < loaded.length ? loaded[index + 1] : null;
          let sceneMs = Math.max(2400, (totalMs * plannedWeights[index]) / weightSum);
          if (entry.sceneAudioBuffer && audioContext && audioDestination) {
            sceneMs = Math.max(sceneMs, (entry.sceneAudioBuffer.duration || 0) * 1000 + Math.round(AUDIO_LEAD_IN_SEC * 1000) + AUDIO_TAIL_PAD_MS);
            const sceneAudioSrc = audioContext.createBufferSource();
            sceneAudioSrc.buffer = entry.sceneAudioBuffer;
            sceneAudioSrc.connect(audioDestination);
            sceneAudioSrc.start(audioContext.currentTime + AUDIO_LEAD_IN_SEC);
            sceneAudioSources.push(sceneAudioSrc);
          }
          const rawCaptionSource = captionLanguage === "off"
            ? ""
            : captionLanguage === "english"
              ? (englishCaptionByScene[String(entry.scene.scene_number)] || entry.scene.dialogue_english || entry.scene.on_screen_text || entry.scene.dialogue_hindi || entry.scene.narration || "")
              : (entry.scene.dialogue_hindi ?? entry.scene.narration ?? entry.scene.on_screen_text ?? "");
          const captionWindowSec = Math.max(
            1.5,
            sceneMs / 1000 - (entry.sceneAudioBuffer ? AUDIO_LEAD_IN_SEC + AUDIO_TAIL_PAD_MS / 1000 : 0.25)
          );
          const sceneCaptionCues = captionLanguage === "off"
            ? []
            : buildTimedSentenceCues(rawCaptionSource, captionWindowSec, 64);
          const effectiveCaptionStyle = captionStyle === "auto"
            ? (entry.scene.has_lip_sync ? "dialogue" : "narration")
            : captionStyle;

          entry.activeSubIdx = 0;
          if (entry.video) {
            if (prestartedVideoEntry !== entry) {
              entry.video.currentTime = 0;
              await entry.video.play().catch(() => {});
            }
          }
          prestartedVideoEntry = null;

          const start = performance.now();
          while (performance.now() - start < sceneMs) {
            const elapsedMs = performance.now() - start;
            const remainingMs = Math.max(0, sceneMs - elapsedMs);
            const t = Math.min(1, elapsedMs / sceneMs);
            // Advance seamlessly across chained VO sub-clips instead of looping a single clip
            if (entry.subVideos && entry.subVideos.length > 1) {
              const targetIdx = Math.min(entry.subVideos.length - 1, Math.floor(t * entry.subVideos.length));
              if (targetIdx !== entry.activeSubIdx) {
                const prevVid = entry.subVideos[entry.activeSubIdx];
                if (prevVid) prevVid.pause();
                entry.activeSubIdx = targetIdx;
                const nextSub = entry.subVideos[targetIdx];
                if (nextSub) {
                  nextSub.currentTime = 0;
                  nextSub.play().catch(() => {});
                }
              }
            }
            const inCrossfade = CROSSFADE_MS > 0 && Boolean(nextEntry) && remainingMs <= CROSSFADE_MS;

            if (inCrossfade && nextEntry.video && prestartedVideoEntry !== nextEntry) {
              prestartedVideoEntry = nextEntry;
              nextEntry.activeSubIdx = 0;
              nextEntry.video.currentTime = 0;
              nextEntry.video.play().catch(() => {});
            }

            ctx.fillStyle = "#080707"; ctx.fillRect(0, 0, width, height);
            if (inCrossfade) {
              const fadeProgress = Math.max(0, Math.min(1, 1 - remainingMs / CROSSFADE_MS));
              if (autoTransition === "smoothleft") {
                drawEntryVisual(entry, t, 1, -width * fadeProgress);
                drawEntryVisual(nextEntry, fadeProgress * 0.04, 1, width * (1 - fadeProgress));
              } else {
                drawEntryVisual(nextEntry, fadeProgress * 0.04, autoTransition === "dissolve" ? fadeProgress : 1);
                drawEntryVisual(entry, t, 1 - fadeProgress);
              }
            } else {
              const openingAlpha = index === 0 && elapsedMs < 180 ? Math.max(0, Math.min(1, elapsedMs / 180)) : 1;
              drawEntryVisual(entry, t, openingAlpha);
            }

            if (showWatermark && watermarkText.trim()) {
              ctx.save();
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.font = "600 18px sans-serif";
              ctx.fillStyle = "#d8b66f";
              ctx.fillText(watermarkText.trim().slice(0, 48), width / 2, 54);
              ctx.restore();
            }
            if (captionLanguage !== "off" && sceneCaptionCues.length) {
              const speechSec = entry.sceneAudioBuffer
                ? Math.max(0, elapsedMs / 1000 - AUDIO_LEAD_IN_SEC)
                : elapsedMs / 1000;
              const activeCue = findActiveCaptionCue(sceneCaptionCues, speechSec);
              if (activeCue?.text) {
                drawSingleLineCaption(ctx, activeCue.text, {
                  width,
                  height,
                  captionStyle: effectiveCaptionStyle,
                  cue: activeCue,
                  currentSec: speechSec,
                });
              }
            }
            if (Math.round(t * 100) % 10 === 0) setRenderProgress(Math.round(((index + t) / loaded.length) * 100));
            await new Promise(resolve => requestAnimationFrame(resolve));
          }
          if (entry.subVideos?.length) {
            entry.subVideos.forEach(sv => { try { sv.pause(); } catch {} });
          } else if (entry.video) {
            entry.video.pause();
          }
        }
      } finally {
        sceneAudioSources.forEach(src => { try { src.stop(); } catch { /* ignore */ } });
      }
      if (audioElement) audioElement.pause();
      recorder.stop(); await stopped;
      if (audioContext) await audioContext.close();
      const blob = new Blob(chunks, { type: mimeType });
      setWebmBlob(blob);
      await exportMediaFile({
        blob,
        fileName: buildDescriptiveFileName({
          prefix: "Project",
          title: `${selectedProject.title}_Draft`,
          fallback: "CinematicDraft",
          ext: "webm",
        }),
        title: `${selectedProject.title} WebM Draft`,
      });
      setRenderProgress(100);
      return blob;
    } catch (error) { setRenderError(error.message || "Could not render the video draft."); return null; }
    finally {
      videoElementsToCleanup.forEach(vid => { try { vid.pause(); vid.removeAttribute("src"); } catch { /* ignore */ } });
      if (stream) stream.getTracks().forEach(track => track.stop());
      setRenderBusy(false);
    }
  }

  function getEffectiveOutroCtaText() {
    const parts = [];
    if (ctaLikeCommentSubscribe) parts.push("Like • Comment • Subscribe");
    if (ctaFollow) parts.push("Follow");
    return parts.join(" • ");
  }

  function estimateTotalStorySeconds() {
    const scenes = sortScenesByIndex(selectedPlan?.scenes || []);
    return scenes.reduce((sum, sc) => {
      const k = String(sc.scene_number);
      const voDur = Number(sc.vo_duration_sec || sceneAudios[k]?.metadata?.voiceOverDurationSec || 0);
      const clipDur = Number(animatedClips[k]?.metadata?.duration_seconds || 0);
      const planned = Number(sc.duration_sec || sc.duration_seconds || 5);
      return sum + Math.max(voDur, clipDur, planned, 2);
    }, 0);
  }

  async function buildStoryExportManifest() {
    const isReel = selectedProject?.format === "reel";
    const width = isReel ? 1080 : 1920;
    const height = isReel ? 1920 : 1080;
    const scenes = sortScenesByIndex(selectedPlan?.scenes || []);
    const clips = [];
    const sfxTracks = [];
    let runningOffset = 0;
    const effTransType = autoTransitionsAndSfx ? (autoTransition || "fade") : "none";
    const effTransDur = effTransType === "none" ? 0 : 0.4;

    for (const sc of scenes) {
      const k = normalizeSceneKey(sc.scene_number);
      const rec = lookupBySceneKey(animatedClips, k);
      const voRec = lookupBySceneKey(sceneAudios, k);
      const scImg = lookupBySceneKey(sceneImages, k);
      const voDur = Number(sc.vo_duration_sec || voRec?.metadata?.voiceOverDurationSec || 0);
      const fallbackDur = Number(sc.duration_sec || sc.duration_seconds || 5);
      const totalDur = Math.max(2, voDur || Number(rec?.metadata?.duration_seconds) || fallbackDur);
      const subClips = Array.isArray(rec?.metadata?.sub_clips) && rec.metadata.sub_clips.length ? rec.metadata.sub_clips : null;

      if (autoTransitionsAndSfx) {
        for (const cue of detectSceneSfxCues(sc)) {
          sfxTracks.push({
            scene_number: Number(k) || Number(sc.scene_number),
            type: cue,
            start_sec: Number(runningOffset.toFixed(2)),
          });
        }
      }

      if (subClips) {
        let voOffset = 0;
        const scRatio = sc.aspect_ratio || selectedPlan?.aspect_ratio || (isReel ? "9:16" : "16:9");
        const scAngle = String(sc.camera_angle || `full-body ${scRatio} eye-level wide`).trim();
        const scCount = Math.max(1, Number(sc.subject_count) || (Array.isArray(sc.character_ids) && sc.character_ids.length) || 1);
        const scNeg = String(sc.negative_prompt || DEFAULT_VIDEO_NEGATIVE_PROMPT).trim();
        for (let i = 0; i < subClips.length; i += 1) {
          const sub = subClips[i];
          const subDur = Math.max(2, Number(sub.duration_seconds) || totalDur / subClips.length);
          const partLabel = normalizePartLabel(sub.part_label, k, i, subClips.length);
          clips.push({
            scene_number: Number(k) || Number(sc.scene_number),
            sub_clip_index: i,
            part_label: partLabel,
            narration_beat: sub.narration_beat || "",
            motion_prompt: sub.motion_prompt || sc.animation_prompt || sc.motion_prompt || "",
            camera_angle: scAngle,
            subject_count: scCount,
            negative_prompt: scNeg,
            duration_sec: Number(subDur.toFixed(2)),
            audio_offset_sec: Number(voOffset.toFixed(2)),
            video_data: sub.dataUrl?.startsWith("data:") ? sub.dataUrl : undefined,
            video_url: sub.dataUrl?.startsWith("http") ? sub.dataUrl : undefined,
            // Pass full scene VO to each part; FFmpeg slices [audio_offset_sec : audio_offset_sec + duration_sec] continuously
            audio_data: isValidMediaDataOrUrl(voRec?.dataUrl) && voRec.dataUrl.startsWith("data:") ? voRec.dataUrl : undefined,
            audio_url: isValidMediaDataOrUrl(voRec?.dataUrl) && voRec.dataUrl.startsWith("http") ? voRec.dataUrl : undefined,
          });
          voOffset += subDur;
          runningOffset = Math.max(0, runningOffset + subDur - effTransDur);
        }
      } else if (isValidMediaDataOrUrl(rec?.dataUrl) || isValidImageDataUrl(scImg)) {
        const scRatio = sc.aspect_ratio || selectedPlan?.aspect_ratio || (isReel ? "9:16" : "16:9");
        const scAngle = String(sc.camera_angle || `full-body ${scRatio} eye-level wide`).trim();
        const scCount = Math.max(1, Number(sc.subject_count) || (Array.isArray(sc.character_ids) && sc.character_ids.length) || 1);
        const scNeg = String(sc.negative_prompt || DEFAULT_VIDEO_NEGATIVE_PROMPT).trim();
        clips.push({
          scene_number: Number(k) || Number(sc.scene_number),
          sub_clip_index: 0,
          part_label: k,
          motion_prompt: sc.animation_prompt || sc.motion_prompt || "",
          camera_angle: scAngle,
          subject_count: scCount,
          negative_prompt: scNeg,
          duration_sec: Number(totalDur.toFixed(2)),
          audio_offset_sec: 0,
          video_data: isValidMediaDataOrUrl(rec?.dataUrl) && rec.dataUrl.startsWith("data:") ? rec.dataUrl : undefined,
          video_url: isValidMediaDataOrUrl(rec?.dataUrl) && rec.dataUrl.startsWith("http") ? rec.dataUrl : undefined,
          image_data: !isValidMediaDataOrUrl(rec?.dataUrl) && isValidImageDataUrl(scImg) && scImg.startsWith("data:") ? scImg : undefined,
          audio_data: isValidMediaDataOrUrl(voRec?.dataUrl) && voRec.dataUrl.startsWith("data:") ? voRec.dataUrl : undefined,
          audio_url: isValidMediaDataOrUrl(voRec?.dataUrl) && voRec.dataUrl.startsWith("http") ? voRec.dataUrl : undefined,
        });
        runningOffset = Math.max(0, runningOffset + totalDur - effTransDur);
      }
    }

    // Double-enforce strict numeric clip ordering in manifest
    clips.sort((a, b) => (a.scene_number - b.scene_number) || (a.sub_clip_index - b.sub_clip_index));

    const effectiveCtaText = getEffectiveOutroCtaText();
    const effectiveCtaEnabled = Boolean(effectiveCtaText);
    let stickerB64 = "";
    if (effectiveCtaEnabled) {
      const pngBlob = await generateOutroCtaPngBlob(width, height, effectiveCtaText);
      if (pngBlob) {
        stickerB64 = await new Promise(resolve => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => resolve("");
          reader.readAsDataURL(pngBlob);
        });
      }
    }

    const selectedHyperframesClips = hyperframesEnabled ? parseHyperframesClipList(hyperframesClipList) : [];

    return {
      project_id: selectedProject?.id,
      title: selectedPlan?.title || selectedProject?.title || "Sanatan Story",
      output_filename: safeSlugFilename(selectedProject?.title || "sanatan-story", "full-story", "mp4"),
      width,
      height,
      fps: 24,
      cta_flags: {
        include_like_comment_subscribe: Boolean(ctaLikeCommentSubscribe),
        include_follow: Boolean(ctaFollow),
      },
      transition: {
        type: effTransType,
        duration_sec: effTransDur,
      },
      sfx_enabled: Boolean(autoTransitionsAndSfx),
      sfx_tracks: sfxTracks,
      outro_cta: {
        enabled: effectiveCtaEnabled,
        duration_sec: 4.5,
        text: effectiveCtaText,
        ...(stickerB64 ? { sticker_png_base64: stickerB64 } : {}),
      },
      ...(wordTimestampsJson.length ? { word_timestamps: wordTimestampsJson } : {}),
      ...(hyperframesEnabled && selectedHyperframesClips.length
        ? { hyperframes: { enabled: true, clips: selectedHyperframesClips } }
        : {}),
      clips,
    };
  }

  async function buildFullStoryMp4() {
    if (!selectedProject || !selectedPlan?.scenes?.length || buildFullStoryBusy || renderBusy || mp4Busy) return;
    const totalEstSec = Math.min(MAX_STORY_DURATION_SEC, estimateTotalStorySeconds());
    setBuildFullStoryBusy(true);
    setRenderError("");
    setManifestFallbackNotice(null);
    setMp4Progress(2);

    try {
      if (totalEstSec <= CLIENT_WASM_MAX_SECONDS) {
        setMp4Status(`Short story (~${Math.round(totalEstSec)}s ≤ ${CLIENT_WASM_MAX_SECONDS}s): Rendering + stitching real MP4 on-device (tablet-safe WASM)…`);
        const renderedBlob = await renderCinematicDraft();
        if (renderedBlob) {
          await convertDraftToMp4(renderedBlob, totalEstSec);
        }
        return;
      }

      // >45s (up to 300s / 5 min): real server-side or GitHub Actions FFmpeg stitch (NEVER auto-open raw JSON or print dialog)
      setMp4Status(`Full story (~${Math.round(totalEstSec)}s > ${CLIENT_WASM_MAX_SECONDS}s): Preparing ordered FFmpeg stitch job…`);
      setMp4Progress(15);
      const manifest = await buildStoryExportManifest();
      if (!manifest.clips.length) {
        throw new Error("Generate at least one scene image or video clip before building MP4.");
      }

      setMp4Status("Sending ordered clips + SFX + CTA to FFmpeg stitch backend…");
      setMp4Progress(35);
      try {
        const resp = await studioFetch(`${API}/api/studio/export/stitch-manifest`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: createRequestTimeoutSignal(300_000),
          body: JSON.stringify(manifest),
        });
        if (resp.ok) {
          const mp4Blob = await resp.blob();
          const prevUrl = finalMp4Preview?.blobUrl;
          if (prevUrl?.startsWith("blob:")) {
            try { URL.revokeObjectURL(prevUrl); } catch {}
          }
          const previewUrl = URL.createObjectURL(mp4Blob);
          setFinalMp4Preview({
            blobUrl: previewUrl,
            blob: mp4Blob,
            fileName: manifest.output_filename,
            sizeBytes: mp4Blob.size,
            source: "Python + FFmpeg Stitch Backend",
          });
          await exportMediaFile({
            blob: mp4Blob,
            fileName: manifest.output_filename,
            title: `${selectedProject.title} Full Story MP4`,
          });
          setMp4Progress(100);
          setMp4Status("Full Story MP4 ready — preview below & downloaded!");
          return;
        }
        if (![404, 405, 501].includes(resp.status)) {
          const errData = await resp.json().catch(() => ({}));
          throw new Error(errData.detail || `Backend FFmpeg stitch HTTP ${resp.status}`);
        }
      } catch (backendErr) {
        if (backendErr?.name !== "TypeError") {
          console.warn("Backend stitch returned error:", backendErr);
        }
      }

      // Fallback 2: Dispatch real GitHub Actions FFmpeg workflow via Worker proxy (URL-only manifest, never huge inline base64)
      const urlOnlyClips = manifest.clips.map(c => ({
        scene_number: c.scene_number,
        sub_clip_index: c.sub_clip_index,
        part_label: c.part_label,
        duration_sec: c.duration_sec,
        audio_offset_sec: c.audio_offset_sec || 0,
        ...(c.video_url ? { video_url: c.video_url } : {}),
        ...(c.image_url ? { image_url: c.image_url } : {}),
        ...(c.audio_url ? { audio_url: c.audio_url } : {}),
      }));
      const urlOnlyManifest = {
        ...manifest,
        outro_cta: {
          enabled: manifest.outro_cta.enabled,
          duration_sec: manifest.outro_cta.duration_sec,
          text: manifest.outro_cta.text,
        },
        clips: urlOnlyClips,
      };
      const hasMissingRemoteUrls = urlOnlyClips.some(c => !c.video_url && !c.image_url);
      if (hasMissingRemoteUrls) {
        setMp4Progress(0);
        setMp4Status("Backend FFmpeg stitch unreachable — local media clips require the Python backend /api/studio/export/stitch-manifest (exceeds GitHub dispatch 60 KB limit).");
        setManifestFallbackNotice({
          manifest: urlOnlyManifest,
          fileName: manifest.output_filename.replace(/\.mp4$/i, ".manifest.json"),
          reason: "Local-only media clips cannot fit inside GitHub workflow_dispatch (60 KB cap). Start/connect the Python FFmpeg backend at /api/studio/export/stitch-manifest, or host clips on public HTTPS URLs to dispatch GitHub Actions.",
          actionsUrl: "https://github.com/swamisatyendranath/sanatan-facebook-automation/actions/workflows/story-stitch-mp4.yml",
        });
        return;
      }

      setMp4Status("Trying GitHub Actions FFmpeg stitch workflow (compact URL manifest)…");
      setMp4Progress(60);
      try {
        const ghResp = await studioFetch(`${API}/api/studio/export/trigger-github-stitch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            manifest: urlOnlyManifest,
            output_name: manifest.output_filename,
            ref: "premium-upgrade",
          }),
        });
        const ghData = await ghResp.json().catch(() => ({}));
        if (ghResp.ok && ghData.dispatched) {
          setMp4Progress(100);
          setMp4Status(`GitHub Actions FFmpeg stitch dispatched for ${ghData.output_name}! Download the MP4 artifact once completed.`);
          setManifestFallbackNotice({
            manifest: urlOnlyManifest,
            fileName: manifest.output_filename.replace(/\.mp4$/i, ".manifest.json"),
            reason: "Workflow dispatched! Open Actions to monitor and download the consolidated MP4 artifact.",
            actionsUrl: ghData.actions_url,
          });
          return;
        }
        setManifestFallbackNotice({
          manifest: urlOnlyManifest,
          fileName: manifest.output_filename.replace(/\.mp4$/i, ".manifest.json"),
          reason: ghData.detail || "Connect Python FFmpeg backend or set GITHUB_DISPATCH_TOKEN secret on Worker to stitch >45s stories automatically.",
          actionsUrl: "https://github.com/swamisatyendranath/sanatan-facebook-automation/actions/workflows/story-stitch-mp4.yml",
        });
      } catch (ghErr) {
        setManifestFallbackNotice({
          manifest: urlOnlyManifest,
          fileName: manifest.output_filename.replace(/\.mp4$/i, ".manifest.json"),
          reason: ghErr?.message || "Server-side FFmpeg stitch endpoint is not reachable yet.",
          actionsUrl: "https://github.com/swamisatyendranath/sanatan-facebook-automation/actions/workflows/story-stitch-mp4.yml",
        });
      }
      setMp4Progress(0);
      setMp4Status("Action needed: enable Python FFmpeg backend or GITHUB_DISPATCH_TOKEN for >45s stories.");
    } catch (err) {
      setRenderError(err.message || "Full Story MP4 build failed.");
      setMp4Status("Build stopped.");
    } finally {
      setBuildFullStoryBusy(false);
    }
  }

  async function convertDraftToMp4(blobOverride = null, durationOverride = null) {
    const sourceBlob = blobOverride instanceof Blob ? blobOverride : webmBlob;
    if (!sourceBlob) { setRenderError("Render a cinematic WebM draft first."); return; }
    const estDurationSec = Number(durationOverride || estimateTotalStorySeconds() || 0);
    if (estDurationSec > CLIENT_WASM_MAX_SECONDS) {
      setRenderError(`In-browser FFmpeg WASM is guarded to ≤ ${CLIENT_WASM_MAX_SECONDS}s on 8GB Android tablets. Use "Build Full Story MP4" for manifest-based backend / GitHub Actions FFmpeg stitching (up to 300s).`);
      return;
    }
    setMp4Busy(true); setMp4Progress(1); setMp4Status("Starting MP4 converter…"); setRenderError("");
    let ffmpeg;
    const engineUrls = [];
    const tempFilesToClean = [];
    try {
      setMp4Status("Preparing converter modules…");
      const [{ FFmpeg }, { fetchFile }] = await Promise.all([import("@ffmpeg/ffmpeg"), import("@ffmpeg/util")]);
      ffmpeg = new FFmpeg();
      ffmpeg.on("progress", ({ progress }) => {
        const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
        setMp4Progress(25 + Math.round(pct * 0.7));
        setMp4Status(pct >= 100 ? "Finishing MP4 file…" : "Encoding video… " + pct + "%");
      });
      const baseURL = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";
      async function fetchEngineAsset(url, label, start, span, mime) {
        setMp4Status("Downloading " + label + "…");
        const response = await fetch(url);
        if (!response.ok || !response.body) throw new Error("Could not download " + label + " (HTTP " + response.status + ").");
        const total = Number(response.headers.get("content-length")) || 0;
        const reader = response.body.getReader();
        const chunks = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value); received += value.length;
          if (total) setMp4Progress(start + Math.min(span, Math.round((received / total) * span)));
        }
        const blobUrl = URL.createObjectURL(new Blob(chunks, { type: mime }));
        engineUrls.push(blobUrl);
        setMp4Progress(start + span);
        return blobUrl;
      }
      const coreURL = await fetchEngineAsset(baseURL + "/ffmpeg-core.js", "MP4 engine", 3, 4, "text/javascript");
      const wasmURL = await fetchEngineAsset(baseURL + "/ffmpeg-core.wasm", "video encoder", 7, 17, "application/wasm");
      setMp4Status("Starting video encoder…");
      await ffmpeg.load({ coreURL, wasmURL });
      setMp4Progress(25);
      setMp4Status("Preparing your video…");
      await ffmpeg.writeFile("sanatan-input.webm", await fetchFile(sourceBlob));
      tempFilesToClean.push("sanatan-input.webm");

      const execArgs = ["-i", "sanatan-input.webm"];
      const effCtaText = getEffectiveOutroCtaText();
      if (effCtaText && estDurationSec >= 5) {
        const isReel = selectedProject?.format === "reel";
        const ctaBlob = await generateOutroCtaPngBlob(isReel ? 720 : 1280, isReel ? 1280 : 720, effCtaText);
        if (ctaBlob) {
          await ffmpeg.writeFile("outro-cta.png", await fetchFile(ctaBlob));
          tempFilesToClean.push("outro-cta.png");
          const ctaStart = Math.max(0, estDurationSec - 4.5).toFixed(2);
          execArgs.push(
            "-loop", "1", "-i", "outro-cta.png",
            "-filter_complex", `[1:v]format=rgba,fade=t=in:st=${ctaStart}:d=0.6:alpha=1[cta];[0:v][cta]overlay=0:0:enable='between(t,${ctaStart},${estDurationSec.toFixed(2)})':shortest=1[vout]`,
            "-map", "[vout]", "-map", "0:a?"
          );
        }
      }
      setMp4Status("Encoding MP4…");
      execArgs.push("-c:v", "libx264", "-preset", "ultrafast", "-crf", "25", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "sanatan-output.mp4");
      tempFilesToClean.push("sanatan-output.mp4");
      await ffmpeg.exec(execArgs);
      setMp4Status("Preparing download…");
      const output = await ffmpeg.readFile("sanatan-output.mp4");
      const mp4 = new Blob([output.buffer], { type: "video/mp4" });
      try { await ffmpeg.deleteFile("sanatan-input.webm"); } catch {}
      try { await ffmpeg.deleteFile("outro-cta.png"); } catch {}
      try { await ffmpeg.deleteFile("sanatan-output.mp4"); } catch {}
      const mp4FileName = safeSlugFilename(selectedProject.title, "full-story", "mp4");
      if (finalMp4Preview?.blobUrl?.startsWith("blob:")) {
        try { URL.revokeObjectURL(finalMp4Preview.blobUrl); } catch {}
      }
      setFinalMp4Preview({
        blobUrl: URL.createObjectURL(mp4),
        blob: mp4,
        fileName: mp4FileName,
        sizeBytes: mp4.size,
        source: "Client FFmpeg WASM (≤45s tablet-safe)",
      });
      await exportMediaFile({ blob: mp4, fileName: mp4FileName, title: `${selectedProject.title} MP4` });
      if (driveStatus?.connected) {
        setMp4Status("Syncing exported MP4 to 5 TB Google Drive...");
        const upForm = new FormData();
        upForm.append("file", mp4, mp4FileName);
        upForm.append("source_studio", "projects");
        upForm.append("asset_type", "video");
        upForm.append("project_id", selectedProject.id);
        upForm.append("file_name", mp4FileName);
        studioFetch(`${API}/api/drive/upload`, { method: "POST", body: upForm })
          .then(() => loadDriveStatusAndAssets())
          .catch(() => {});
      }
      setMp4Progress(100); setMp4Status("MP4 ready — export finished.");
    } catch (error) {
      // Fix 5: Safe FFmpeg cleanup with instant fallback to individual MP4 downloads
      console.error("FFmpeg merge failed:", error);
      setMp4Status("Merge failed — offering individual scene downloads…");
      
      const shouldFallback = window.confirm(
        "FFmpeg merge encountered an error (browser memory/CORS limit).\n\n" +
        "Download individual scene MP4 files instead?"
      );
      
      if (shouldFallback) {
        try {
          setMp4Status("Preparing individual scene downloads…");
          const scenes = selectedPlan?.scenes || [];
          let downloadCount = 0;
          
          for (const scene of scenes) {
            const key = String(scene.scene_number);
            const clip = animatedClips[key];
            if (clip?.dataUrl) {
              try {
                await exportMediaFile({
                  dataUrl: clip.dataUrl,
                  fileName: buildDescriptiveFileName({
                    prefix: "Scene",
                    title: `${selectedProject?.title || "Video"}_Scene${key.padStart(2, "0")}`,
                    fallback: `Scene${key}`,
                    ext: "mp4",
                  }),
                  title: `Scene ${key}`,
                });
                downloadCount += 1;
                setMp4Progress(Math.round((downloadCount / scenes.length) * 100));
              } catch (dlErr) {
                console.error(`Scene ${key} download failed:`, dlErr);
              }
            }
          }
          
          setMp4Status(`Downloaded ${downloadCount} individual scene MP4 files.`);
          setMp4Progress(100);
        } catch (fallbackErr) {
          setRenderError("Individual scene downloads also failed: " + (fallbackErr.message || "unknown error"));
        }
      } else {
        setMp4Status("Conversion stopped.");
        setRenderError("MP4 conversion failed: " + (error.message || "browser memory or codec limitation") + ". On phone/tablet, try a shorter draft or use desktop Chrome.");
      }
    } finally {
      // Fix 5: Safe cleanup - delete WASM FS files, terminate FFmpeg, and revoke all blob URLs
      if (ffmpeg) {
        for (const fname of tempFilesToClean) {
          try { await ffmpeg.deleteFile(fname); } catch {}
        }
        try {
          ffmpeg.terminate();
        } catch (termErr) {
          console.error("FFmpeg termination error:", termErr);
        }
      }
      engineUrls.forEach(url => {
        try {
          URL.revokeObjectURL(url);
        } catch (revokeErr) {
          console.error("Blob URL revocation error:", revokeErr);
        }
      });
      setMp4Busy(false);
    }
  }

  async function copyPrompt(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPrompt(label);
      window.setTimeout(() => setCopiedPrompt(""), 1800);
    } catch {
      setPlanError("Clipboard access was blocked. Select and copy the prompt text manually.");
    }
  }

  function downloadPromptPack() {
    if (!selectedPlan?.scenes?.length) return;
    const pack = selectedPlan.scenes.map(scene =>
      `SCENE ${scene.scene_number}\nIMAGE PROMPT\n${scene.visual_prompt || ""}\n\nANIMATION PROMPT\n${scene.animation_prompt || ""}`
    ).join("\n\n========================================\n\n");
    const file = new Blob([`SANATAN AI VIDEO STUDIO — VISUAL PROMPT PACK\n${selectedPlan.title || selectedProject?.title || ""}\n\n${pack}`], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = buildDescriptiveFileName({
      prefix: "Project",
      title: `${selectedPlan.title || selectedProject?.title || "Prompts"}_Prompts`,
      fallback: "Prompts",
      ext: "txt",
    });
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function createProject(event) {
    event.preventDefault();
    if (!form.topic.trim()) {
      setNotice("Please enter a video topic first.");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const response = await studioFetch(`${API}/api/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: form.title.trim() || form.topic.trim(),
          topic: form.topic.trim(),
          format: form.format,
          language: form.language,
          style: form.style,
          duration_seconds: Number(form.duration)
        })
      });
      if (!response.ok) throw new Error("Could not save the project. Check that the backend is running.");
      const data = await safeParseJson(response);
      setProjects(current => [data.project, ...current]);
      setNotice("Project brief saved. Open it from My Projects to create the script, artwork, voiceover and video draft.");
      setForm(initialForm);
      setSelectedProject(null);
      setActive("projects");
    } catch (error) {
      setNotice(error.message || "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  const nav = [
    { id: "create", label: "Create video", icon: WandSparkles },
    { id: "storyboard", label: "Storyboard & Lip-Sync", icon: Clapperboard },
    { id: "projects", label: "My projects", icon: FolderOpen },
    { id: "visuals", label: "Visual & Animation Studio", icon: Sparkles },
    { id: "captions", label: "Add Caption", icon: Captions },
    { id: "pipeline", label: "Production pipeline", icon: Layers3 },
    { id: "voiceover", label: "Voice-over Studio", icon: Mic2 },
    { id: "extract-audio", label: "Extract Video Audio", icon: Film },
    { id: "songs", label: "Songs Studio", icon: Music2 },
    { id: "sounds", label: "Sound Effects", icon: AudioLines }
  ];

  function renderOnePromptStoryGenerator() {
    const planPreview = computeAutoClipPlanPreview();
    const durationChoices =
      storyProductionMode === "documentary"
        ? [
            { value: 120, label: "2 min (120s)" },
            { value: 180, label: "3 min (180s)" },
            { value: 240, label: "4 min (240s)" },
            { value: 300, label: "5 min (300s max)" },
          ]
        : [
            { value: 30, label: "30 seconds" },
            { value: 45, label: "45 seconds (Optimal)" },
            { value: 60, label: "60 seconds" },
            { value: 90, label: "90 seconds (Story-Driven)" },
            { value: 120, label: "120 seconds (2 min Story)" },
            { value: 180, label: "180 seconds (3 min Story)" },
            { value: 240, label: "240 seconds (4 min Story)" },
            { value: 300, label: "300 seconds (5 min max)" },
          ];

    return (
      <form className="plan-block one-prompt-story-box" onSubmit={generateOnePromptStoryboard}>
        <div className="generated-heading" style={{ marginBottom: "8px" }}>
          <div className="eyebrow"><span/> ONE-PROMPT STORY + AUTO-CLIP + LIP-SYNC GENERATOR</div>
          <h2 style={{ fontSize: "20px", margin: "4px 0 0" }}>Ek Prompt se Poori Storyboard, Hindi Audio &amp; Lip-Sync Video</h2>
        </div>
        <div className="auto-mode-toggle-row">
          <button
            type="button"
            className={`format-card ${storyProductionMode === "shorts" ? "selected" : ""}`}
            onClick={() => {
              setStoryProductionMode("shorts");
              setStoryTargetDuration(45);
              setStorySceneCount("auto");
              setCanvaPreset("shorts");
            }}
          >
            <div className="format-icon"><Smartphone size={18}/></div>
            <div>
              <strong>YouTube Shorts / Reels</strong>
              <small>Locks 9:16 (1080×1920) · 5–8 Fast Clips · 3–5s Hook</small>
            </div>
            <span className="radio-dot"></span>
          </button>
          <button
            type="button"
            className={`format-card ${storyProductionMode === "documentary" ? "selected" : ""}`}
            onClick={() => {
              setStoryProductionMode("documentary");
              setStoryTargetDuration(240);
              setStorySceneCount("auto");
              setCanvaPreset("thumbnail");
            }}
          >
            <div className="format-icon"><Youtube size={18}/></div>
            <div>
              <strong>Full Documentary</strong>
              <small>Locks 16:9 (1920×1080) · 12–45 Clips · 5 Story Chapters</small>
            </div>
            <span className="radio-dot"></span>
          </button>
        </div>

        <textarea
          className="scene-inline-textarea"
          rows={3}
          value={storyPrompt}
          onChange={e => setStoryPrompt(e.target.value)}
          placeholder="e.g. भगवान श्रीकृष्ण और सुदामा की मित्रता की भावुक कथा — संवाद और दिव्य दर्शन के साथ..."
        />

        <div className="one-prompt-controls">
          <label className="vs-inline-select">
            <span>Target Duration</span>
            <select value={storyTargetDuration} onChange={e => setStoryTargetDuration(Number(e.target.value))}>
              {durationChoices.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
          </label>
          <label className="vs-inline-select">
            <span>Scenes / Clips</span>
            <select
              value={storySceneCount}
              onChange={e => setStorySceneCount(e.target.value === "auto" ? "auto" : Number(e.target.value))}
            >
              <option value="auto">Auto (Recommended · ~{computeAutoClipPlanPreview(storyProductionMode, storyTargetDuration, "auto").clips} Clips)</option>
              {[4, 5, 6, 7, 8, 12, 16, 24, 30, 40].map(n => <option key={n} value={n}>{n} Clips (Manual)</option>)}
            </select>
          </label>
          <label className="vs-inline-select">
            <span>Style</span>
            <select value={storyVisualStyle} onChange={e => setStoryVisualStyle(e.target.value)}>
              {IMAGE_STYLE_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          <label className="vs-inline-select">
            <span>Voice</span>
            <select value={storyVoicePreset} onChange={e => setStoryVoicePreset(e.target.value)}>
              <option value="male_hindi">Male Hindi · Charon / Madhur</option>
              <option value="female_hindi">Female Hindi · Aoede / Swara</option>
              <option value="toddler_boy">Toddler Boy · Aarav</option>
              <option value="toddler_girl">Toddler Girl · Ananya</option>
            </select>
          </label>
          <button className="primary-btn" type="submit" disabled={storyBusy || !storyPrompt.trim()}>
            {storyBusy ? <LoaderCircle className="spin" size={16}/> : <Sparkles size={16}/>}
            {storyBusy ? "Planning Clips…" : "Generate Full Storyboard"}
          </button>
        </div>

        <div className="auto-plan-summary-badge" role="status" aria-live="polite">
          <Sparkles size={14}/>
          <strong>{planPreview.badge}</strong>
          <span>· Speech Pacing ~2.2 Hindi words/s · Locked {planPreview.aspectRatio}</span>
        </div>

        {storyError && <div className="notice" style={{ marginTop: "10px" }}><AlertCircle size={16}/>{storyError}</div>}
      </form>
    );
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNav ? "sidebar-open" : ""}`}>
        <div className="brand">
          <div className="brand-mark">ॐ</div>
          <div><strong>SANATAN AI</strong><span>VIDEO STUDIO</span></div>
          <button className="icon-btn close-nav" onClick={() => setMobileNav(false)} aria-label="Close menu"><X size={18}/></button>
        </div>
        <div className="workspace-label">WORKSPACE</div>
        <nav>
          {nav.map(item => {
            const Icon = item.icon;
            return <button key={item.id} className={`nav-item ${active === item.id ? "active" : ""}`} onClick={() => {setActive(item.id); if (item.id !== "storyboard") setSelectedProject(null); setMobileNav(false);}}>
              <Icon size={18}/><span>{item.label}</span>
            </button>;
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="plan-card">
            <div className="plan-icon"><Sparkles size={17}/></div>
            <strong>Free-first studio</strong>
            <p>Paid generation stays off until you approve it.</p>
          </div>
          <div className="connection"><span className={`status-dot ${apiState}`}></span><span>{apiState === "online" ? "Studio engine connected" : apiState === "checking" ? "Connecting…" : "Backend not connected"}</span></div>
        </div>
      </aside>

      {mobileNav && <button className="scrim" onClick={() => setMobileNav(false)} aria-label="Close navigation"/>}

      <main className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setMobileNav(true)} aria-label="Open menu"><Menu size={20}/></button>
          <div className="breadcrumb">Workspace <span>/</span> <b>{nav.find(n => n.id === active)?.label}</b></div>
          <div className="topbar-right">
            <div className="hf-status-wrapper" ref={hfDropdownRef}>
              <div
                className={`hf-status-pill ${
                  hfTokenStatus.ready_count === null
                    ? "checking"
                    : hfTokenStatus.ready_count > 0
                      ? "ready"
                      : "resting"
                }`}
                title={
                  hfTokenStatus.ready_count === 0
                    ? `All ${hfTokenStatus.token_count || 0} Hugging Face ZeroGPU tokens are resting or unavailable`
                    : `${hfTokenStatus.ready_count ?? 0}/${hfTokenStatus.token_count || 0} Hugging Face token slots ready — click to inspect per-token usage`
                }
              >
                <button
                  type="button"
                  className="hf-status-toggle-btn"
                  aria-expanded={hfDropdownOpen}
                  aria-haspopup="dialog"
                  onClick={() => {
                    const nextOpen = !hfDropdownOpen;
                    setHfDropdownOpen(nextOpen);
                    if (nextOpen) loadHfTokenStatus();
                  }}
                >
                  <span className="hf-status-dot" />
                  <span>
                    {hfTokenStatus.ready_count === null
                      ? "HF Tokens: Checking…"
                      : hfTokenStatus.ready_count > 0
                        ? `HF Tokens: ${hfTokenStatus.ready_count}/${hfTokenStatus.token_count || 0} Ready`
                        : "ZeroGPU Resting (Cooldown)"}
                  </span>
                  <ChevronDown size={12} className={`hf-chevron ${hfDropdownOpen ? "open" : ""}`} />
                </button>
                <button
                  type="button"
                  className="hf-status-refresh-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    loadHfTokenStatus();
                  }}
                  disabled={hfTokenStatus.loading}
                  aria-label="Refresh Hugging Face token & quota status"
                  title="Refresh HF token status"
                >
                  <RefreshCw size={11} className={hfTokenStatus.loading ? "spin" : ""} />
                </button>
              </div>
              {hfDropdownOpen && (
                <div className="hf-status-dropdown" role="dialog" aria-label="Hugging Face Tokens Usage and Status">
                  <div className="hf-dropdown-header">
                    <div className="hf-dropdown-summary">
                      <strong>Hugging Face Token Pool</strong>
                      <span>
                        Active: {hfTokenStatus.ready_count ?? 0} / {hfTokenStatus.token_count || 0} Ready · Resting:{" "}
                        {hfTokenStatus.resting_count || 0} · Invalid: {hfTokenStatus.invalid_count || 0}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="hf-dropdown-close"
                      onClick={() => setHfDropdownOpen(false)}
                      aria-label="Close HF tokens dropdown"
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="hf-dropdown-list">
                    {(hfTokenStatus.tokens || []).length === 0 ? (
                      <div className="hf-dropdown-empty">
                        {hfTokenStatus.loading ? "Loading token pool…" : "No Hugging Face token stats returned yet."}
                      </div>
                    ) : (
                      (hfTokenStatus.tokens || []).map((tok) => {
                        const tokStatus = tok.status || (tok.invalid ? "invalid" : tok.resting ? "resting" : "ready");
                        const cooldownSec = Number(tok.remaining_cooldown_sec ?? tok.cooldown_remaining_seconds ?? 0);
                        return (
                          <div key={`${tok.slot}-${tok.masked}`} className="hf-dropdown-row">
                            <div className="hf-dropdown-row-top">
                              <div className="hf-dropdown-id">
                                <strong>Slot #{tok.slot || tok.index}</strong>
                                <code>{tok.masked}</code>
                                <span className={`hf-source-badge ${tok.source === "CF_HF_TOKEN" ? "cf" : ""}`}>
                                  {tok.source || "HF_TOKENS"}
                                </span>
                              </div>
                              <span className={`hf-token-badge ${tokStatus}`}>
                                {tokStatus === "invalid"
                                  ? "Invalid 401"
                                  : tokStatus === "resting"
                                    ? `Resting (${formatCooldownCountdown(cooldownSec)})`
                                    : "Ready"}
                              </span>
                            </div>
                            <div className="hf-dropdown-row-meta">
                              <span>Today: {tok.requests_today ?? 0}</span>
                              <span>Total: {tok.total_requests ?? tok.uses ?? 0}</span>
                              <span>Last used: {formatRelativeUsageTime(tok.last_used_at)}</span>
                            </div>
                            {tok.last_error && (
                              <div className="hf-dropdown-row-err">{String(tok.last_error).slice(0, 120)}</div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
            {canvaStatus?.connected ? (
              <button
                type="button"
                className="drive-pill connected"
                onClick={() => {
                  setCanvaImportDefaultTarget("thumbnail");
                  setCanvaImportOpen(true);
                }}
                title="Open Canva Pro Studio Import & Assets"
              >
                <Palette size={13}/>
                <span>Canva Pro Connected</span>
              </button>
            ) : (
              <a
                className="drive-pill"
                href={buildCanvaLoginUrl(API)}
                title="Connect Canva Pro (OAuth 2.0 PKCE)"
              >
                <Palette size={13}/>
                <span>Connect Canva Pro</span>
              </a>
            )}
            <button
              type="button"
              className={`drive-pill ${driveStatus?.connected ? "connected" : ""}`}
              onClick={() => setSettingsOpen(true)}
              title="Open Workspace Settings & 5 TB Google Drive Auto-Save"
            >
              {driveStatus?.connected ? <Cloud size={13}/> : <CloudOff size={13}/>}
              <span>{driveStatus?.connected ? "Drive Connected · Auto-Save ON" : "Connect Google Drive"}</span>
            </button>
            {(apiState === "offline" || authNeeded) && (
              <button type="button" className="text-copy-btn" onClick={loadProjects}>
                <RefreshCw size={12}/> Wake / Retry
              </button>
            )}
            <button
              type="button"
              className="icon-btn settings-trigger-btn"
              onClick={() => setSettingsOpen(true)}
              aria-label="Workspace Settings & Google Drive"
              title="Settings, Private Key & Google Drive"
            >
              <Settings2 size={18}/>
            </button>
            <span className="private-pill"><span/> PRIVATE WORKSPACE</span>
            <div className="avatar">S</div>
          </div>
        </header>

        {(healthBanner || authNeeded) && (
          <div className={`health-banner ${apiState === "offline" || authNeeded ? "warn" : ""}`} role="status" aria-live="polite">
            <div className="health-banner-copy">
              {apiState === "checking" ? <LoaderCircle className="spin" size={14}/> : <AlertCircle size={14}/>}
              <span>{healthBanner || "Workspace access key required."}</span>
            </div>
            <div className="health-banner-actions">
              <button type="button" className="text-copy-btn" onClick={() => loadProjects()}><RefreshCw size={12}/> Retry</button>
              <button type="button" className="text-copy-btn" onClick={() => setSettingsOpen(true)}><Settings2 size={12}/> Settings</button>
            </div>
          </div>
        )}

        {(canvaError || canvaNotice) && (
          <div className={`health-banner ${canvaError ? "warn" : ""}`} role="status" aria-live="polite">
            <div className="health-banner-copy">
              {canvaError ? <AlertCircle size={14}/> : <CheckCircle2 size={14}/>}
              <span>{canvaError || canvaNotice}</span>
            </div>
            <div className="health-banner-actions">
              {canvaError && /scope/i.test(canvaError) && (
                <a className="text-copy-btn" href={buildCanvaLoginUrl(API, "core")}>Retry Core Scopes</a>
              )}
              {canvaError && (
                <a className="text-copy-btn" href={buildCanvaLoginUrl(API)}>Retry Connect</a>
              )}
              <button
                type="button"
                className="text-copy-btn"
                onClick={() => { setCanvaError(""); setCanvaNotice(""); }}
              >
                <X size={12}/> Dismiss
              </button>
            </div>
          </div>
        )}

        {active === "create" && <section className="content">
          <div className="hero-row divine-hero">
            <div className="hero-copy-block"><div className="eyebrow"><span/> YOUR DEVOTIONAL PRODUCTION DESK</div><div className="hero-mantra">॥ ॐ नमः शिवाय ॥</div><h1>Where devotion<br/><em>meets creation.</em></h1><p className="hero-copy">Create cinematic Sanatan stories with the power of AI — scripts, visuals, voice and sound in one sacred creative space.</p><div className="hero-sanctity"><span>卐 शुभम्</span><i></i><span>ॐ</span><i></i><span>त्रिशूल</span></div></div>
            <div className="hero-art divine-art mahadev-single-art" aria-label="Mahadev seated in deep meditation with divine golden light"><img className="mahadev-single-image" src="https://www.godpictures.in/image/data/Shiva/shiva-wallpaper-hd-kailash-meditation-variant.png" alt="Mahadev in full-body meditation on Mount Kailash, illuminated by golden divine light" loading="eager"/><div className="mahadev-image-shade"/><div className="mahadev-backlight"/><div className="mahadev-image-caption"><span>॥ ॐ नमः शिवाय ॥</span><strong>महादेव</strong></div><div className="mahadev-light-rays"/></div>
          </div>

          <div className="section-heading"><div><h2>Start a new production</h2><p>Set your creative direction. You can refine every scene later.</p></div><span className="step-tag">01 <i/> PROJECT BRIEF</span></div>

          <form className="create-grid" onSubmit={createProject}>
            <div className="form-panel">
              <div className="song-label-row" style={{ marginBottom: "6px" }}>
                <label className="field-label" style={{ margin: 0 }}>VIDEO TOPIC</label>
                <div className="song-label-actions">
                  <button
                    type="button"
                    className="song-clear-btn"
                    disabled={!form.topic.trim() || busy}
                    onClick={() => {
                      setUndoClear({ field: "create-topic", value: form.topic });
                      setForm(curr => ({ ...curr, topic: "" }));
                    }}
                  >
                    <X size={12}/> Clear
                  </button>
                  <button
                    type="button"
                    className="song-clear-btn"
                    disabled={busy}
                    onClick={() => {
                      setForm(initialForm);
                      setUndoClear(null);
                      setNotice("");
                    }}
                    title="Reset all project creation fields"
                  >
                    <RotateCcw size={12}/> Reset
                  </button>
                </div>
              </div>
              {undoClear?.field === "create-topic" && (
                <div className="undo-toast" role="status">
                  <span>Topic cleared.</span>
                  <button type="button" className="text-copy-btn" onClick={() => { setForm(curr => ({ ...curr, topic: undoClear.value })); setUndoClear(null); }}>
                    Undo
                  </button>
                </div>
              )}
              <input className="text-input topic-input" value={form.topic} onChange={e => { setForm({...form, topic:e.target.value}); if (undoClear?.field === "create-topic") setUndoClear(null); }} placeholder="e.g. The divine childhood of Lord Ganesha" />
              <div className="song-label-row" style={{ marginBottom: "6px" }}>
                <label className="field-label" style={{ margin: 0 }}>PROJECT NAME <span>OPTIONAL</span></label>
                <button
                  type="button"
                  className="song-clear-btn"
                  disabled={!form.title.trim() || busy}
                  onClick={() => {
                    setUndoClear({ field: "create-title", value: form.title });
                    setForm(curr => ({ ...curr, title: "" }));
                  }}
                >
                  <X size={12}/> Clear
                </button>
              </div>
              {undoClear?.field === "create-title" && (
                <div className="undo-toast" role="status">
                  <span>Project name cleared.</span>
                  <button type="button" className="text-copy-btn" onClick={() => { setForm(curr => ({ ...curr, title: undoClear.value })); setUndoClear(null); }}>
                    Undo
                  </button>
                </div>
              )}
              <input className="text-input" value={form.title} onChange={e => { setForm({...form, title:e.target.value}); if (undoClear?.field === "create-title") setUndoClear(null); }} placeholder="Give your production a name" />

              <div className="field-label format-label">OUTPUT FORMAT</div>
              <div className="format-options">
                <button type="button" className={`format-card ${form.format === "reel" ? "selected" : ""}`} onClick={() => setForm({...form,format:"reel"})}>
                  <div className="format-icon"><Smartphone size={19}/></div><div><strong>Reels & Shorts</strong><small>9:16 · Vertical</small></div><span className="radio-dot"></span>
                </button>
                <button type="button" className={`format-card ${form.format === "youtube" ? "selected" : ""}`} onClick={() => setForm({...form,format:"youtube"})}>
                  <div className="format-icon"><Youtube size={19}/></div><div><strong>YouTube video</strong><small>16:9 · Landscape</small></div><span className="radio-dot"></span>
                </button>
              </div>

              <div className="two-fields">
                <div><label className="field-label">LANGUAGE</label><select className="text-input" value={form.language} onChange={e => setForm({...form,language:e.target.value})}><option>Hindi</option><option>English</option><option>Hinglish</option></select></div>
                <div><label className="field-label">DURATION</label><select className="text-input" value={form.duration} onChange={e => setForm({...form,duration:e.target.value})}><option value="30">30 seconds</option><option value="60">60 seconds</option><option value="120">2 minutes</option><option value="180">3 minutes</option><option value="240">4 minutes</option><option value="300">5 minutes (max)</option></select></div>
              </div>
              <label className="field-label">VISUAL DIRECTION</label>
              <select className="text-input" value={form.style} onChange={e => setForm({...form,style:e.target.value})}>
                <option>Cinematic devotional documentary</option><option>Mythological TV series style</option><option>Photorealistic divine imagery</option><option>Traditional Indian miniature art</option><option>Spiritual educational explainer</option>
              </select>
              <div className="form-footer"><span><CheckCircle2 size={15}/> No paid generation is triggered</span><button className="primary-btn" type="submit" disabled={busy}>{busy ? <LoaderCircle className="spin" size={17}/> : <Plus size={17}/>} Create project</button></div>
              {notice && <div className="notice"><AlertCircle size={16}/>{notice}</div>}
            </div>

            <div className="side-panel">
              <div className="preview-label">YOUR PRODUCTION SETTINGS</div>
              <div className="preview-card">
                <div className="preview-art"><div className="preview-mandala">✺</div><div className="preview-center">ॐ</div><div className="preview-caption">SANATAN STORIES</div></div>
                <div className="preview-meta"><span>OUTPUT PRESET</span><strong>{formatLabel}</strong></div>
                <div className="preview-meta"><span>LANGUAGE</span><strong>{form.language}</strong></div>
                <div className="preview-meta"><span>VISUAL STYLE</span><strong>{form.style}</strong></div>
              </div>
              <div className="note-card"><Sparkles size={17}/><div><strong>Automatic, with your approval</strong><p>The studio will prepare scripts, scenes, visuals, voice and editing jobs. You stay in control of final exports.</p></div></div>
            </div>
          </form>
        </section>}

        {(active === "storyboard" || (active === "projects" && selectedProject)) && <section className="content">
          {selectedProject && active === "projects" && <button className="icon-btn" onClick={() => setSelectedProject(null)} aria-label="Back to projects"><ArrowLeft size={18}/> Back to projects</button>}
          <div className="page-heading"><div className="eyebrow"><span/> {selectedProject ? "PROJECT STORYBOARD & LIP-SYNC" : "AI STORYBOARD STUDIO"}</div><h1>{selectedProject ? selectedProject.title : "Story & Lip-Sync Studio."}</h1><p>{selectedProject ? "Your saved production brief, scene images, Hindi dialogues, and lip-synced videos." : "Enter a single story prompt to generate scenes, artwork, Hindi voiceovers, and lip-synced videos."}</p></div>
          {renderOnePromptStoryGenerator()}
          <CanvaProBar
            apiBase={API}
            canvaStatus={canvaStatus}
            canvaBusy={canvaBusy || !!canvaEditBusyKey}
            canvaError={canvaError}
            lastEditUrl={canvaLastEditUrl}
            onDisconnect={disconnectCanva}
            onRefreshStatus={loadCanvaStatus}
            onOpenImport={() => {
              setCanvaImportDefaultTarget("thumbnail");
              setCanvaImportOpen(true);
            }}
          />
          {selectedProject && (
            <>
              <div className="pipeline-list">
                <div className="pipeline-row"><div className="pipeline-number">✓</div><div className="pipeline-icon"><Clapperboard size={19}/></div><div className="pipeline-text"><strong>Project brief saved</strong><span>{selectedProject.topic}</span></div><span className="draft-status">SAVED</span></div>
                <div className="pipeline-row"><div className="pipeline-number">02</div><div className="pipeline-icon"><WandSparkles size={19}/></div><div className="pipeline-text"><strong>Script &amp; storyboard</strong><span>{selectedPlan ? "AI script and scene plan saved." : "Generate a script and scene-by-scene production plan."}</span></div><span className={selectedPlan ? "draft-status" : "planned"}>{selectedPlan ? "READY" : "NEXT"}</span></div>
                <div className="pipeline-row"><div className="pipeline-number">03</div><div className="pipeline-icon"><Image size={19}/></div><div className="pipeline-text"><strong>Scene visuals, Hindi audio &amp; Lip-Sync</strong><span>{driveStatus?.connected ? "Google Drive 5 TB Auto-Save is ON for completed assets." : "Connect Google Drive in Settings for automatic cloud backup."}</span></div><span className="planned">NEXT STAGE</span></div>
              </div>
              <div className="plan-actions"><div><strong>Script &amp; storyboard generator</strong><span>Uses your Gemini API key. This step does not generate images or videos.</span></div><button className="primary-btn" onClick={generatePlan} disabled={planBusy}>{planBusy ? <LoaderCircle className="spin" size={17}/> : <Sparkles size={17}/>} {planBusy ? "Writing your plan…" : selectedPlan ? "Regenerate script" : "Generate script & storyboard"}</button></div>
              {planError && <div className="notice"><AlertCircle size={16}/>{planError}</div>}
            </>
          )}
          {selectedPlan && <div className="generated-plan">
            <div className="generated-heading"><div className="eyebrow"><span/> AI PRODUCTION PLAN</div><h2>{selectedPlan.title}</h2></div>
            <div className="plan-block"><label>OPENING HOOK</label><p>{selectedPlan.hook}</p></div>
            <div className="plan-block">
              <div className="prompt-label-row">
                <label>FULL NARRATION</label>
                <button
                  className="text-copy-btn"
                  type="button"
                  onClick={enhanceFullNarration}
                  disabled={sceneEnhanceBusy === "full:narration" || !String(selectedPlan.full_narration || "").trim()}
                  title={skipEnhance ? "Skip Enhance is ON: uses local cache only" : "Polish full story narration at story level"}
                >
                  {sceneEnhanceBusy === "full:narration" ? <LoaderCircle className="spin" size={12}/> : <WandSparkles size={12}/>}
                  {sceneEnhanceBusy === "full:narration" ? "Enhancing…" : "Enhance Full Narration"}
                </button>
              </div>
              <p className="narration-text">{selectedPlan.full_narration}</p>
              <div className="voiceover-tools">
                <label className="vs-inline-select">
                  <span>Project Voice (Narrator)</span>
                  <select
                    value={projectVoiceChoice}
                    onChange={e => {
                      setProjectVoiceChoice(e.target.value);
                      setPlanDirty(true);
                    }}
                  >
                    {PROJECT_VOICE_OPTIONS.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
                  </select>
                </label>
                <button className="secondary-btn" type="button" onClick={generateVoiceover} disabled={voiceBusy}>{voiceBusy ? <LoaderCircle className="spin" size={15}/> : <AudioLines size={15}/>} {voiceBusy ? "Generating Hindi voice…" : voiceoverUrl ? "Regenerate voiceover" : "Generate AI voiceover"}</button>
                {voiceoverUrl && <button className="secondary-btn" type="button" onClick={downloadVoiceover}><Download size={15}/> Download WAV</button>}
              </div>
              {Array.isArray(selectedPlan.character_bibles) && selectedPlan.character_bibles.length > 0 && (
                <div style={{ marginTop: "10px", display: "grid", gap: "8px" }}>
                  <label style={{ fontSize: "10px", letterSpacing: "1.2px", color: "#d6b878", fontWeight: 700 }}>
                    CHARACTER VOICES (FALLBACK → PROJECT VOICE)
                  </label>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                    {selectedPlan.character_bibles.map(ch => {
                      const cid = String(ch.character_id || "");
                      if (!cid) return null;
                      return (
                        <label className="vs-inline-select" key={cid}>
                          <span>{ch.display_name || cid}</span>
                          <select
                            value={characterVoices[cid] || ""}
                            onChange={e => {
                              const val = e.target.value;
                              setCharacterVoices(curr => ({ ...curr, [cid]: val }));
                              setPlanDirty(true);
                            }}
                          >
                            <option value="">Use Project Voice (Fallback)</option>
                            {PROJECT_VOICE_OPTIONS.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
                          </select>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              {voiceoverUrl && <audio className="voiceover-player" controls controlsList="nodownload" preload="metadata" src={voiceoverUrl}/>}
              {voiceError && <div className="notice"><AlertCircle size={16}/>{voiceError}</div>}
            </div>
            <div className="scene-heading"><h3>Scene-by-scene storyboard</h3><span>{selectedPlan.scenes?.length || 0} scenes</span></div>
            <div className="visual-tools">
              <div>
                <strong>Stage 2 · Automatic character sheets, scene artwork &amp; AI motion</strong>
                <span>
                  Pipeline: Qwen-Image (HF ZeroGPU 5x, 3s spacing) → FLUX.1-dev → Gemini Image → Cloudflare Backup
                  {referenceImageServiceConfigured ? " · Character reference locking ON." : "."}
                </span>
                {(!referenceImageServiceConfigured || referenceStatusError) && (
                  <small style={{ display: "inline-block", marginTop: "4px", padding: "2px 8px", borderRadius: "999px", background: "rgba(180, 120, 20, 0.22)", border: "1px solid rgba(232, 180, 72, 0.5)", color: "#f6d379", fontSize: "11px" }}>
                    ⚠ {referenceStatusError || "Character reference locking unconfirmed — check /api/media/status."}
                  </small>
                )}
              </div>
              <label className="vs-inline-select">
                <span>Default Style</span>
                <select value={defaultSceneStyle} onChange={e => setDefaultSceneStyle(e.target.value)}>
                  {IMAGE_STYLE_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <label className="vs-inline-select">
                <span>Image Model</span>
                <select
                  value={projectImageModel}
                  onChange={e => {
                    setProjectImageModel(e.target.value);
                    setPlanDirty(true);
                  }}
                >
                  {IMAGE_MODEL_CHOICES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </label>
              <label className="vs-inline-select">
                <span>Video Engine</span>
                <select
                  value={projectVideoEngine}
                  onChange={e => {
                    setProjectVideoEngine(e.target.value);
                    setPlanDirty(true);
                  }}
                >
                  {VIDEO_ENGINE_CHOICES.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
                </select>
              </label>
              <label className="vs-inline-select watermark-toggle-label">
                <input
                  type="checkbox"
                  checked={showWatermark}
                  onChange={e => {
                    setShowWatermark(e.target.checked);
                    setPlanDirty(true);
                  }}
                />
                <span>Watermark</span>
                {showWatermark && (
                  <input
                    className="watermark-inline-input"
                    value={watermarkText}
                    onChange={e => {
                      setWatermarkText(e.target.value);
                      setPlanDirty(true);
                    }}
                    placeholder="Channel / Brand mark"
                    maxLength={48}
                  />
                )}
              </label>
              <label className="vs-inline-select">
                <span>Captions</span>
                <select
                  value={captionLanguage}
                  onChange={e => {
                    setCaptionLanguage(e.target.value);
                    setPlanDirty(true);
                  }}
                >
                  <option value="hindi">On · Hindi (Single-Line)</option>
                  <option value="english">On · English (Single-Line)</option>
                  <option value="off">Off (No Captions)</option>
                </select>
              </label>
              {captionLanguage !== "off" && (
                <label className="vs-inline-select">
                  <span>Caption Style</span>
                  <select
                    value={captionStyle}
                    onChange={e => {
                      setCaptionStyle(e.target.value);
                      setPlanDirty(true);
                    }}
                  >
                    <option value="auto">Dialogue &amp; Narration (Auto)</option>
                    <option value="dialogue">Dialogue Style</option>
                    <option value="narration">Narration Style</option>
                  </select>
                </label>
              )}
              <label className="vs-inline-select">
                <span>Canva Preset</span>
                <select value={canvaPreset} onChange={e => setCanvaPreset(e.target.value)}>
                  {CANVA_DESIGN_PRESETS.map(cp => <option key={cp.id} value={cp.id}>{cp.label}</option>)}
                </select>
              </label>
              <button
                className="secondary-btn"
                type="button"
                onClick={() => {
                  setCanvaImportDefaultTarget("thumbnail");
                  setCanvaImportOpen(true);
                }}
              >
                <Palette size={15}/> Import from Canva
              </button>
              <button
                className={planDirty ? "primary-btn" : "secondary-btn"}
                type="button"
                onClick={() => saveProjectPlanEdits()}
                disabled={planSaving}
              >
                {planSaving ? <LoaderCircle className="spin" size={15}/> : <Save size={15}/>}
                {planSaving ? "Saving edits…" : planDirty ? "Save Storyboard Edits" : "Storyboard Saved"}
              </button>
              <button className="primary-btn" type="button" onClick={() => generateAllScenesPipeline({ includeVideo: true })} disabled={allScenesBatchBusy || batchBusy || !!imageBusy || !!animationBusy}>
                {allScenesBatchBusy ? <LoaderCircle className="spin" size={15}/> : <Sparkles size={15}/>}
                {allScenesBatchBusy ? (allScenesBatchStatus || "Generating All Scenes…") : "Generate All Scenes (Images + Audio + Video)"}
              </button>
              <button
                className="secondary-btn"
                type="button"
                onClick={() => generateAllScenesPipeline({ includeVideo: false })}
                disabled={allScenesBatchBusy || batchBusy || !!imageBusy || !!animationBusy}
                title="Quota-safe mode: generates character sheets, scene images, and Hindi voiceovers without starting ZeroGPU video jobs"
              >
                {allScenesBatchBusy ? <LoaderCircle className="spin" size={15}/> : <AudioLines size={15}/>}
                Generate All Images &amp; Audio Only
              </button>
              <button className="secondary-btn" type="button" onClick={generateAllSceneImages} disabled={batchBusy || allScenesBatchBusy || !!imageBusy || characterSheetBusy || imageServiceConfigured === false}>{batchBusy || characterSheetBusy ? <LoaderCircle className="spin" size={15}/> : <Image size={15}/>} {batchBusy || characterSheetBusy ? "Building character sheets & scenes…" : "Generate character sheets + all scenes"}</button>
              {imageServiceConfigured === false && <span className="service-warning">Configure NVIDIA, Gemini, or Cloudflare credentials in Render to enable image generation.</span>}
              <label className="vs-inline-select">
                <span>Auto Transition</span>
                <select value={autoTransition} onChange={e => setAutoTransition(e.target.value)} disabled={!autoTransitionsAndSfx}>
                  <option value="fade">Smooth Crossfade (0.4s)</option>
                  <option value="dissolve">Dissolve (0.4s)</option>
                  <option value="smoothleft">Smooth Slide Left (0.4s)</option>
                  <option value="none">Hard Cut (None)</option>
                </select>
              </label>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "10px 14px", width: "100%", padding: "8px 10px", borderRadius: "8px", border: "1px solid #3c3428", background: "#14120f" }}>
                <label className="vs-inline-select watermark-toggle-label" style={{ cursor: "pointer" }}>
                  <input type="checkbox" checked={ctaLikeCommentSubscribe} onChange={e => setCtaLikeCommentSubscribe(e.target.checked)} />
                  <span>Include Like / Comment / Subscribe</span>
                </label>
                <label className="vs-inline-select watermark-toggle-label" style={{ cursor: "pointer" }}>
                  <input type="checkbox" checked={ctaFollow} onChange={e => setCtaFollow(e.target.checked)} />
                  <span>Include Follow</span>
                </label>
                <label className="vs-inline-select watermark-toggle-label" style={{ cursor: "pointer" }}>
                  <input type="checkbox" checked={autoTransitionsAndSfx} onChange={e => setAutoTransitionsAndSfx(e.target.checked)} />
                  <span>Auto-apply Transitions &amp; SFX (lightning, impact, whoosh, chime)</span>
                </label>
              </div>
              <button
                className="primary-btn"
                type="button"
                onClick={buildFullStoryMp4}
                disabled={buildFullStoryBusy || renderBusy || mp4Busy || (!Object.keys(sceneImages).length && !Object.keys(animatedClips).length)}
                title="≤45s uses tablet-safe client FFmpeg WASM; >45s (up to 300s) uses backend / GitHub Actions FFmpeg stitch"
              >
                {buildFullStoryBusy || renderBusy || mp4Busy ? <LoaderCircle className="spin" size={15}/> : <Film size={15}/>}
                {buildFullStoryBusy || renderBusy || mp4Busy
                  ? `Building MP4 ${renderBusy ? renderProgress : mp4Progress}%`
                  : "Build Full Story MP4"}
              </button>
              <button className="secondary-btn" type="button" onClick={renderCinematicDraft} disabled={renderBusy || buildFullStoryBusy || (!Object.keys(sceneImages).length && !Object.keys(animatedClips).length)}>{renderBusy ? <LoaderCircle className="spin" size={15}/> : <Film size={15}/>} {renderBusy ? `Rendering ${renderProgress}%` : "Render cinematic draft"}</button>
              <button className="secondary-btn" type="button" onClick={() => convertDraftToMp4()} disabled={mp4Busy || buildFullStoryBusy || !webmBlob}>{mp4Busy ? <LoaderCircle className="spin" size={15}/> : <Download size={15}/>} {mp4Busy ? `Converting MP4 ${mp4Progress}%` : "Export MP4"}</button>
              {(renderBusy || mp4Busy || buildFullStoryBusy || mp4Status) && <div className="mp4-progress-panel" role="status" aria-live="polite"><div className="mp4-progress-copy"><span>{renderBusy ? `Rendering draft timeline… ${renderProgress}%` : mp4Status}</span><strong>{renderBusy ? renderProgress : mp4Progress}%</strong></div><div className="mp4-progress-track"><div className="mp4-progress-fill" style={{width: (renderBusy ? renderProgress : mp4Progress) + "%"}}/></div></div>}
              {finalMp4Preview?.blobUrl && (
                <div className="plan-block" style={{ width: "100%", marginTop: "8px", borderColor: "#2f6b4b" }}>
                  <div className="prompt-label-row" style={{ flexWrap: "wrap", gap: "8px" }}>
                    <label>FINAL FULL-STORY MP4 READY ({Math.max(1, Math.round((finalMp4Preview.sizeBytes || 0) / 1024))} KB · {finalMp4Preview.source})</label>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
                      <label className="vs-inline-select watermark-toggle-label" style={{ cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={remotionPreviewEnabled}
                          onChange={e => setRemotionPreviewEnabled(e.target.checked)}
                        />
                        <span>Remotion Overlay Preview</span>
                      </label>
                      <button
                        className="primary-btn"
                        type="button"
                        onClick={() => exportMediaFile({ blob: finalMp4Preview.blob, fileName: finalMp4Preview.fileName, title: finalMp4Preview.fileName })}
                      >
                        <Download size={14}/> Download MP4
                      </button>
                    </div>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px", marginBottom: "8px", fontSize: "12px", color: "#c9c0b2" }}>
                    <label className="secondary-btn" style={{ cursor: "pointer", padding: "5px 10px" }}>
                      <Captions size={13}/> Load Faster-Whisper JSON
                      <input
                        type="file"
                        accept="application/json,.json"
                        style={{ display: "none" }}
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (!file) return;
                          try {
                            const text = await file.text();
                            const words = parseFasterWhisperTimestamps(text);
                            if (!words.length) throw new Error("No valid {start, end, text} word entries found.");
                            setWordTimestampsJson(words);
                            setWordTimestampsFileName(file.name);
                            setWordTimestampsError("");
                            setRemotionPreviewEnabled(true);
                          } catch (err) {
                            setWordTimestampsError(err?.message || "Invalid Faster-Whisper JSON.");
                          }
                        }}
                      />
                    </label>
                    {wordTimestampsJson.length > 0 && (
                      <>
                        <span>{wordTimestampsFileName || "word_timestamps.json"} · {wordTimestampsJson.length} words</span>
                        <button
                          type="button"
                          className="text-copy-btn"
                          onClick={() => {
                            setWordTimestampsJson([]);
                            setWordTimestampsFileName("");
                            setWordTimestampsError("");
                          }}
                        >
                          Clear
                        </button>
                      </>
                    )}
                    {wordTimestampsError && <span style={{ color: "#f08a7e" }}>{wordTimestampsError}</span>}
                  </div>
                  {remotionPreviewEnabled ? (
                    <Suspense fallback={<div style={{ padding: "16px", color: "#c9c0b2", fontSize: "12px" }}>Loading Remotion overlay timeline…</div>}>
                      <RemotionTimelinePreview
                        videoUrl={finalMp4Preview.blobUrl}
                        durationSeconds={Math.min(MAX_STORY_DURATION_SEC, estimateTotalStorySeconds())}
                        width={selectedProject?.format === "reel" ? 1080 : 1920}
                        height={selectedProject?.format === "reel" ? 1920 : 1080}
                        fps={24}
                        title={selectedPlan?.title || selectedProject?.title || ""}
                        subtitle={selectedPlan?.hook || ""}
                        words={wordTimestampsJson}
                        outroText={getEffectiveOutroCtaText()}
                      />
                    </Suspense>
                  ) : (
                    <video controls playsInline preload="metadata" src={finalMp4Preview.blobUrl} style={{ width: "100%", maxHeight: "420px", borderRadius: "8px", background: "#000" }} />
                  )}
                </div>
              )}
              {manifestFallbackNotice && (
                <div className="notice" style={{ width: "100%", flexDirection: "column", alignItems: "flex-start", gap: "8px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <AlertCircle size={16}/>
                    <span>{manifestFallbackNotice.reason}</span>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                    {manifestFallbackNotice.actionsUrl && (
                      <a className="secondary-btn" href={manifestFallbackNotice.actionsUrl} target="_blank" rel="noreferrer">
                        <ExternalLink size={14}/> Open GitHub Stitch Workflow
                      </a>
                    )}
                    <button
                      type="button"
                      className="text-copy-btn"
                      onClick={() => exportMediaFile({
                        blob: new Blob([JSON.stringify(manifestFallbackNotice.manifest, null, 2)], { type: "application/json" }),
                        fileName: manifestFallbackNotice.fileName,
                        title: manifestFallbackNotice.fileName,
                      })}
                    >
                      <Download size={13}/> Download manifest JSON (advanced)
                    </button>
                  </div>
                </div>
              )}
              {planSavedNote && <span className="draft-status">{planSavedNote}</span>}
              <button className="secondary-btn" type="button" onClick={downloadPromptPack}><Download size={15}/> Download prompt pack</button>
              <button className="secondary-btn" type="button" onClick={() => copyPrompt(sortScenesByIndex(selectedPlan.scenes || []).map(scene => `SCENE ${scene.scene_number}\n${scene.visual_prompt || ""}`).join("\n\n"), "all")}>
                {copiedPrompt === "all" ? <Check size={15}/> : <Copy size={15}/>} {copiedPrompt === "all" ? "Copied all" : "Copy all image prompts"}
              </button>
            </div>
            {(() => {
              const ordered = sortScenesByIndex(selectedPlan.scenes || []);
              const total = ordered.length;
              const getExpectedParts = s => {
                const k = normalizeSceneKey(s.scene_number);
                const aud = lookupBySceneKey(sceneAudios, k);
                const vo = Number(s.vo_duration_sec || aud?.metadata?.voiceOverDurationSec || 0);
                if (!s.anim_duration_override && vo > 5.0) {
                  return computeVoSubClipPlan(vo, s.duration_sec || s.duration_seconds || 5, 5.5, k).clipCount;
                }
                return 1;
              };
              const imgReady = ordered.filter(s => isValidImageDataUrl(lookupBySceneKey(sceneImages, s.scene_number))).length;
              const imgApproved = ordered.filter(s => {
                const k = normalizeSceneKey(s.scene_number);
                return isValidImageDataUrl(lookupBySceneKey(sceneImages, k)) && (!imageApprovalGate || lookupBySceneKey(approvedImages, k) === true);
              }).length;
              const audReady = ordered.filter(s => isValidMediaDataOrUrl(lookupBySceneKey(sceneAudios, s.scene_number)?.dataUrl)).length;
              const vidReady = ordered.filter(s => isClipComplete(lookupBySceneKey(animatedClips, s.scene_number), getExpectedParts(s))).length;
              const pendingAnimateCount = ordered.filter(s => {
                const k = normalizeSceneKey(s.scene_number);
                const hasImg = isValidImageDataUrl(lookupBySceneKey(sceneImages, k));
                const isAppr = !imageApprovalGate || lookupBySceneKey(approvedImages, k) === true;
                return hasImg && isAppr && !isClipComplete(lookupBySceneKey(animatedClips, k), getExpectedParts(s));
              }).length;
              const failedCount = ordered.filter(s => {
                const k = normalizeSceneKey(s.scene_number);
                const rec = lookupBySceneKey(animatedClips, k);
                const isDone = isClipComplete(rec, getExpectedParts(s));
                return !isDone && (batchClipProgress[k]?.status === "error" || Boolean(rec?.metadata?.partial));
              }).length;
              return (
                <div
                  style={{
                    position: "sticky",
                    top: "8px",
                    zIndex: 8,
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "10px",
                    padding: "10px 14px",
                    margin: "10px 0 12px",
                    borderRadius: "10px",
                    border: "1px solid #5c4b2c",
                    background: "rgba(22, 18, 14, 0.96)",
                    backdropFilter: "blur(6px)",
                  }}
                >
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", fontSize: "12px", color: "#eee3cf" }}>
                    <strong>Images Ready: {imgReady} / {total}</strong>
                    <span>·</span>
                    <span>Approved: {imgApproved} / {total}</span>
                    <span>·</span>
                    <span>Audio: {audReady} / {total}</span>
                    <span>·</span>
                    <span>Video: {vidReady} / {total}</span>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
                    <label className="vs-inline-select" style={{ margin: 0 }}>
                      <span>Concurrency</span>
                      <select value={batchAnimateConcurrency} onChange={e => setBatchAnimateConcurrency(Number(e.target.value))}>
                        <option value={1}>1 (Safest)</option>
                        <option value={2}>2 (8GB Tablet)</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      className="secondary-btn"
                      disabled={batchEnhanceBusy || (imgReady === 0 && total === 0)}
                      onClick={batchEnhanceAllAnimationPrompts}
                      title="Single Gemini batch call enhancing motion_prompt, camera_angle, subject_count & negative_prompt for all clips/parts"
                    >
                      {batchEnhanceBusy ? <LoaderCircle className="spin" size={14}/> : <WandSparkles size={14}/>}
                      {batchEnhanceBusy ? "Enhancing All…" : "Enhance All Animation Prompts (Gemini)"}
                    </button>
                    <button
                      type="button"
                      className="primary-btn"
                      disabled={batchAnimateBusy || pendingAnimateCount === 0}
                      onClick={() => animateAllApprovedImages(false)}
                    >
                      {batchAnimateBusy ? <LoaderCircle className="spin" size={14}/> : <Film size={14}/>}
                      {batchAnimateBusy ? "Auto-Animating…" : `Auto-Animate All (VO-Synced) (${pendingAnimateCount})`}
                    </button>
                    {failedCount > 0 && (
                      <button
                        type="button"
                        className="secondary-btn"
                        disabled={batchAnimateBusy}
                        onClick={() => animateAllApprovedImages(true)}
                      >
                        <RotateCcw size={13}/> Retry Failed ({failedCount})
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}
            {(selectedPlan.character_bibles || []).map(character => {
              const sheetKey = `character-sheet:${character.character_id}`;
              const sheetImg = sceneImages[sheetKey];
              if (!isValidImageDataUrl(sheetImg)) return null;
              return (
                <div className="plan-block" key={character.character_id}>
                  <label>AI CHARACTER SHEET · {character.display_name}</label>
                  <img
                    className="scene-image-preview"
                    src={sheetImg}
                    alt={`Character reference sheet for ${character.display_name}`}
                    loading="lazy"
                    onError={() => {
                      setSceneImages(curr => { const next = { ...curr }; delete next[sheetKey]; return next; });
                      setImageError(`Character sheet for ${character.display_name} failed to decode — click Generate character sheets + all scenes to regenerate.`);
                    }}
                  />
                  <p>{referenceImageServiceConfigured ? "Saved as character reference sheet and automatically passed for identity consistency across linked scenes." : "Saved locally in browser as canonical visual reference guide."}</p>
                </div>
              );
            })}
            {imageError && <div className="notice"><AlertCircle size={16}/>{imageError}</div>}{animationError && <div className="notice"><AlertCircle size={16}/>{animationError}</div>}{renderError && <div className="notice"><AlertCircle size={16}/>{renderError}</div>}
            <div className="scene-grid">{sortScenesByIndex(selectedPlan.scenes || []).map(scene => {
              const sceneKey = normalizeSceneKey(scene.scene_number);
              const rawClip = lookupBySceneKey(animatedClips, sceneKey);
              const sceneImgRaw = lookupBySceneKey(sceneImages, sceneKey);
              const sceneImg = isValidImageDataUrl(sceneImgRaw) ? sceneImgRaw : "";
              const rawAud = lookupBySceneKey(sceneAudios, sceneKey);
              const hasValidAudio = isValidMediaDataOrUrl(rawAud?.dataUrl);
              const sceneAud = hasValidAudio ? rawAud : null;
              const dialogueVal = scene.dialogue_hindi ?? scene.narration ?? "";
              const voDurVal = Number(scene.vo_duration_sec || sceneAud?.metadata?.voiceOverDurationSec || 0);
              const splitInfo = computeVoSubClipPlan(voDurVal, scene.duration_sec || scene.duration_seconds || 5, 5.5, sceneKey);
              const expectedPartCount = !scene.anim_duration_override && splitInfo.isSplit ? splitInfo.clipCount : 1;
              const hasAnyVideo = isValidMediaDataOrUrl(rawClip?.dataUrl);
              const hasValidVideo = isClipComplete(rawClip, expectedPartCount);
              const isPartialVideo = hasAnyVideo && !hasValidVideo;
              const clip = hasAnyVideo ? rawClip : null;
              const existingClipDur = Number(clip?.metadata?.duration_seconds || 0);
              const hasMismatch = voDurVal > 0 && existingClipDur > 0 && existingClipDur + 0.5 < voDurVal;
              const syncedAnimDur = voDurVal > 0 && !scene.anim_duration_override
                ? splitInfo.totalAnimSec
                : (Number(scene.anim_duration_seconds) || 4.0);
              const batchState = batchClipProgress[sceneKey];
              const isSceneRunning = animationBusy === sceneKey || batchState?.status === "running";
              const isSceneApproved = !imageApprovalGate || lookupBySceneKey(approvedImages, sceneKey) === true;
              const isLipSync = Boolean(scene.has_lip_sync);
              const completedSubCount = getClipCompletedPartCount(clip);
              const animStatusLabel = hasValidVideo
                ? "Video Ready"
                : isSceneRunning
                  ? (batchState?.progressMessage || animationStatusText || "Animating…")
                  : isPartialVideo
                    ? `Partial ${completedSubCount}/${expectedPartCount}`
                    : batchState?.status === "error"
                      ? "Failed — Retry"
                      : batchState?.status === "queued"
                        ? "Queued"
                        : !sceneImg
                          ? "Needs Image"
                          : !isSceneApproved
                            ? "Needs Approval"
                            : "Ready to Animate";
              return (
                <article className="scene-card" key={scene.scene_number}>
                  <div className="scene-card-top">
                    <div className="scene-card-title-block">
                      <strong>CLIP {scene.scene_number}{scene.title ? ` · ${scene.title}` : ""}</strong>
                      {scene.chapter && <small style={{ display: "block", color: "#d4af37", fontSize: 11 }}>{scene.chapter}</small>}
                    </div>
                    <div className="scene-card-meta-badges">
                      <span className="scene-timing-meta">{scene.duration_sec || scene.duration_seconds}s · {scene.aspect_ratio || (selectedProject?.format === "reel" ? "9:16" : "16:9")} · {isLipSync ? "LIP-SYNC" : "ANIMATE"}</span>
                      {(splitInfo.isSplit || hasMismatch || voDurVal > 0) && (
                        <span
                          className="scene-asset-pill"
                          style={{
                            borderColor: hasMismatch ? "#a84a2d" : "#7a6133",
                            background: hasMismatch ? "#2b1510" : "#221b11",
                            color: hasMismatch ? "#ffb199" : "#f0cf88",
                          }}
                        >
                          {hasMismatch
                            ? `Mismatch: ${voDurVal.toFixed(1)}s VO vs ${existingClipDur.toFixed(1)}s clip`
                            : splitInfo.badgeText}
                        </span>
                      )}
                      {batchState?.status && !(batchState.status === "error" && hasValidVideo) && (
                        <span
                          className="scene-asset-pill"
                          style={{
                            borderColor: batchState.status === "error" ? "#a84a2d" : batchState.status === "done" ? "#2f6b4b" : "#7a6133",
                            color: batchState.status === "error" ? "#ffb199" : batchState.status === "done" ? "#7ed8a6" : "#f0cf88",
                          }}
                        >
                          {hasValidVideo && batchState.status === "done" ? "DONE" : `Batch: ${batchState.status.toUpperCase()}`}
                        </span>
                      )}
                      <div className="scene-asset-badges">
                        <span className={`scene-asset-pill ${sceneImg ? "done" : ""}`}>Image {sceneImg ? "✓" : "—"}</span>
                        <span className={`scene-asset-pill ${hasValidAudio ? "done" : ""}`}>Audio {hasValidAudio ? "✓" : "—"}</span>
                        <span className={`scene-asset-pill ${hasValidVideo ? "done" : ""}`}>
                          {hasValidVideo ? "Video ✓" : isPartialVideo ? `Video ${completedSubCount}/${expectedPartCount}` : "Video —"}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="prompt-label-row">
                    <label>VOICE / HINDI NARRATION (EDITABLE)</label>
                    <label className="vs-inline-select" style={{ gap: "6px", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={isLipSync}
                        onChange={e => updateSceneField(scene.scene_number, "has_lip_sync", e.target.checked)}
                      />
                      <span>Lip-Sync</span>
                    </label>
                  </div>
                  <textarea
                    className="scene-inline-textarea"
                    rows={2}
                    value={dialogueVal}
                    onChange={e => {
                      const val = e.target.value;
                      setSelectedPlan(curr => {
                        if (!curr?.scenes) return curr;
                        return {
                          ...curr,
                          scenes: curr.scenes.map(sc =>
                            Number(sc.scene_number) === Number(scene.scene_number)
                              ? { ...sc, dialogue_hindi: val, narration: val, anim_duration_override: false }
                              : sc
                          ),
                        };
                      });
                      setPlanDirty(true);
                    }}
                  />
                  <div className="scene-image-actions" style={{ margin: "6px 0", flexWrap: "wrap", alignItems: "center" }}>
                    <label className="vs-inline-select" style={{ marginRight: "4px" }}>
                      <span>Speaker Voice</span>
                      <select
                        value={scene.speaker_character_id || ""}
                        onChange={e => updateSceneField(scene.scene_number, "speaker_character_id", e.target.value)}
                      >
                        <option value="">Auto ({resolveVoiceForScene(scene).speakerName} · {resolveVoiceForScene(scene).usedFallback ? "Project Voice" : "Assigned"})</option>
                        <option value="narrator">Narrator (Project Voice)</option>
                        {(selectedPlan.character_bibles || []).map(ch => {
                          const cid = String(ch.character_id || "");
                          if (!cid) return null;
                          const assignedId = characterVoices[cid];
                          const assignedOpt = assignedId ? PROJECT_VOICE_OPTIONS.find(v => v.id === assignedId) : null;
                          return (
                            <option key={cid} value={cid}>
                              {ch.display_name || cid}{assignedOpt ? ` · ${assignedOpt.id}` : " (Fallback)"}
                            </option>
                          );
                        })}
                      </select>
                    </label>
                    <button
                      className="text-copy-btn"
                      type="button"
                      onClick={() => generateSceneAudio(scene)}
                      disabled={!dialogueVal.trim() || sceneAudioBusy === sceneKey}
                      title={`Using voice: ${resolveVoiceForScene(scene).label}`}
                    >
                      {sceneAudioBusy === sceneKey ? <LoaderCircle className="spin" size={13}/> : <AudioLines size={13}/>}
                      {sceneAudioBusy === sceneKey ? "Generating Audio…" : sceneAud?.dataUrl ? "Regenerate Hindi Audio" : "Generate Hindi Audio"}
                    </button>
                    {sceneAud?.dataUrl && (
                      <button className="text-copy-btn" type="button" onClick={() => downloadSceneAudio(scene)}>
                        <Download size={13}/> Audio
                      </button>
                    )}
                  </div>
                  {sceneAud?.dataUrl && (
                    <>
                      <audio className="voiceover-player" controls controlsList="nodownload" preload="metadata" src={sceneAud.dataUrl} style={{ marginBottom: "4px" }}/>
                      {(sceneAud.metadata?.voiceLabel || sceneAud.metadata?.voice) && (
                        <small style={{ color: "#9c9488", display: "block", marginBottom: "6px" }}>
                          Voice: {sceneAud.metadata.speakerName ? `${sceneAud.metadata.speakerName} · ` : ""}{sceneAud.metadata.voiceLabel || sceneAud.metadata.voice}
                        </small>
                      )}
                    </>
                  )}
                  {sceneImg && (
                    <>
                      {splitInfo.isSplit && isValidImageDataUrl(sceneImages[`${sceneKey}:part:1`]) ? (
                        <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(splitInfo.clipCount, 3)}, 1fr)`, gap: "6px" }}>
                          {splitInfo.partLabels.map((lbl, pIdx) => {
                            const pImg = sceneImages[`${sceneKey}:part:${pIdx}`] || (pIdx === 0 ? sceneImg : "");
                            if (!isValidImageDataUrl(pImg)) return null;
                            return (
                              <div key={lbl} style={{ position: "relative" }}>
                                <img className="scene-image-preview" src={pImg} alt={`Scene ${lbl} artwork`} loading="lazy" />
                                <span className="scene-asset-pill" style={{ position: "absolute", top: 6, left: 6, background: "rgba(12,10,8,0.85)", color: "#f0cf88", borderColor: "#7a6133" }}>
                                  {lbl} · {splitInfo.clipDurations[pIdx]?.toFixed(1)}s
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <img
                          className="scene-image-preview"
                          src={sceneImg}
                          alt={`Generated artwork for scene ${scene.scene_number}`}
                          loading="lazy"
                          onError={() => {
                            setSceneImages(curr => { const next = { ...curr }; delete next[sceneKey]; return next; });
                            setImageError(`Scene ${scene.scene_number} artwork failed to decode — regenerate this scene.`);
                          }}
                        />
                      )}
                      <div className="scene-image-actions">
                        {(sceneImageMeta[sceneKey]?.reference_images_dropped ||
                          sceneImageMeta[sceneKey]?.reference_images_used === false ||
                          sceneImageMeta[sceneKey]?.fallback_used) && (
                          <span
                            className="scene-asset-pill"
                            title="Non-blocking continuity notice: verify character face/costume before approving for video."
                            style={{ background: "rgba(180, 120, 20, 0.22)", borderColor: "rgba(232, 180, 72, 0.55)", color: "#f6d379" }}
                          >
                            ⚠ {[
                              sceneImageMeta[sceneKey]?.reference_images_dropped ? "Refs dropped" : "",
                              !sceneImageMeta[sceneKey]?.reference_images_dropped && sceneImageMeta[sceneKey]?.reference_images_used === false ? "No ref used" : "",
                              sceneImageMeta[sceneKey]?.fallback_used ? "Fallback provider" : "",
                            ].filter(Boolean).join(" · ")}
                          </span>
                        )}
                        {imageApprovalGate && (
                          <button
                            className={`text-copy-btn ${approvedImages[sceneKey] ? 'approved-btn' : 'pending-btn'}`}
                            type="button"
                            onClick={() => setApprovedImages(curr => ({ ...curr, [sceneKey]: !curr[sceneKey] }))}
                            style={{
                              backgroundColor: approvedImages[sceneKey] ? '#2d5016' : '#5a3a1a',
                              color: approvedImages[sceneKey] ? '#a4d672' : '#d8b66f',
                              fontWeight: 600,
                            }}
                          >
                            {approvedImages[sceneKey] ? <CheckCircle2 size={13}/> : <Clock3 size={13}/>}
                            {approvedImages[sceneKey] ? 'Approved for Video' : 'Approve Image'}
                          </button>
                        )}
                        <button className="text-copy-btn" type="button" onClick={() => downloadSceneImage(scene)}><Download size={13}/> Download image</button>
                        <button className="text-copy-btn" type="button" onClick={() => upscaleSceneImage(scene)} disabled={!!sceneUpscaleBusy}>
                          {sceneUpscaleBusy === sceneKey ? <LoaderCircle className="spin" size={13}/> : <ZoomIn size={13}/>} {sceneUpscaleBusy === sceneKey ? "Upscaling…" : "Upscale 2x"}
                        </button>
                        <button
                          className="text-copy-btn canva-inline-btn"
                          type="button"
                          onClick={() => editAssetInCanvaPro({
                            key: `scene:${sceneKey}`,
                            imageData: sceneImg,
                            title: `${selectedProject?.title || "Sanatan"} · Scene ${scene.scene_number}`,
                            preset: canvaPreset,
                          })}
                          disabled={!!canvaEditBusyKey}
                          title="Upload to Canva & open in Canva Pro Editor"
                        >
                          {canvaEditBusyKey === `scene:${sceneKey}` ? <LoaderCircle className="spin" size={13}/> : <Palette size={13}/>}
                          {canvaEditBusyKey === `scene:${sceneKey}` ? "Opening Canva…" : "Edit in Canva Pro"}
                        </button>
                      </div>
                    </>
                  )}
                  {clip?.dataUrl && (
                    <div className="scene-ai-video">
                      <video controls controlsList="nodownload" playsInline preload="metadata" src={clip.dataUrl}/>
                      <div className="scene-card-top">
                        <span>{clip.metadata?.has_lip_sync ? "AI LIP-SYNC VIDEO" : "REAL AI VIDEO"} · {clip.metadata?.model || "WAN 2.2"} · {clip.metadata?.fps || 24} FPS</span>
                        <div className="song-label-actions">
                          <button
                            className="text-copy-btn canva-inline-btn"
                            type="button"
                            onClick={() => editAssetInCanvaPro({
                              key: `frame:${sceneKey}`,
                              imageData: "",
                              videoUrl: clip.dataUrl,
                              title: `${selectedProject?.title || "Sanatan"} · Scene ${scene.scene_number} Frame`,
                              preset: selectedProject?.format === "reel" ? "shorts" : "youtube",
                            })}
                            disabled={!!canvaEditBusyKey}
                          >
                            {canvaEditBusyKey === `frame:${sceneKey}` ? <LoaderCircle className="spin" size={13}/> : <Palette size={13}/>}
                            Edit Frame in Canva
                          </button>
                          <button className="text-copy-btn" type="button" onClick={() => downloadAnimatedClip(scene.scene_number)}><Download size={13}/> Download MP4</button>
                        </div>
                      </div>
                      <small>{clip.metadata?.resolution_note || "Included automatically in Render cinematic draft"}</small>
                    </div>
                  )}

                  <div
                    style={{
                      marginTop: "8px",
                      padding: "10px",
                      borderRadius: "10px",
                      border: `1px solid ${hasValidVideo ? "#2f6b4b" : batchState?.status === "error" || isPartialVideo ? "#a84a2d" : "#4a3d27"}`,
                      background: "rgba(18, 15, 11, 0.92)",
                      display: "grid",
                      gap: "8px",
                    }}
                  >
                    <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
                      <label style={{ margin: 0, fontSize: "11px", fontWeight: 700, letterSpacing: "0.04em", color: "#e8d2a0" }}>
                        ANIMATION &amp; MOTION CONTROLS
                      </label>
                      <span
                        className="scene-asset-pill"
                        style={{
                          borderColor: hasValidVideo ? "#2f6b4b" : batchState?.status === "error" || isPartialVideo ? "#a84a2d" : "#7a6133",
                          color: hasValidVideo ? "#7ed8a6" : batchState?.status === "error" || isPartialVideo ? "#ffb199" : "#f0cf88",
                        }}
                      >
                        {animStatusLabel}
                      </span>
                    </div>
                    {batchState?.status === "error" && batchState?.error && (
                      <small style={{ color: "#ffb199", fontSize: "11px", lineHeight: 1.35 }}>
                        {batchState.error}
                      </small>
                    )}
                    {expectedPartCount > 1 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                        {splitInfo.partLabels.map((lbl, pIdx) => {
                          const existingSub = Array.isArray(clip?.metadata?.sub_clips)
                            ? clip.metadata.sub_clips.find(s => Number(s.index) === pIdx || normalizePartLabel(s.part_label, sceneKey, pIdx, expectedPartCount) === lbl)
                            : null;
                          const partDone = isValidMediaDataOrUrl(existingSub?.dataUrl);
                          const pInfo = batchState?.parts?.[lbl];
                          const partRunning = pInfo?.status === "running";
                          const partErr = pInfo?.status === "error" || (!partDone && isPartialVideo);
                          return (
                            <div key={lbl} style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                              <span
                                className="scene-asset-pill"
                                style={{
                                  borderColor: partDone ? "#2f6b4b" : partErr ? "#a84a2d" : "#5c4b2c",
                                  color: partDone ? "#7ed8a6" : partErr ? "#ffb199" : "#f0cf88",
                                }}
                              >
                                {lbl} ({splitInfo.clipDurations[pIdx]?.toFixed(1)}s) {partDone ? "✓" : partRunning ? "…" : partErr ? "✗" : "—"}
                              </span>
                              {!partDone && sceneImg && (
                                <button
                                  type="button"
                                  className="text-copy-btn"
                                  disabled={isSceneRunning || allScenesBatchBusy || batchAnimateBusy}
                                  onClick={() => animateScene(scene, null, { onlyPartIndex: pIdx, existingSubClips: clip?.metadata?.sub_clips || [] })}
                                  title={`Retry only ${lbl} without regenerating completed parts`}
                                >
                                  <RotateCcw size={11}/> Retry {lbl}
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <div className="scene-mini-controls" style={{ margin: 0 }}>
                      <label>
                        <span>Style</span>
                        <select
                          value={scene.style_preset || defaultSceneStyle}
                          onChange={e => updateSceneField(scene.scene_number, "style_preset", e.target.value)}
                        >
                          {IMAGE_STYLE_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                        </select>
                      </label>
                      <label>
                        <span>Camera Motion</span>
                        <select
                          value={scene.camera_motion || "dolly_push_in"}
                          onChange={e => updateSceneField(scene.scene_number, "camera_motion", e.target.value)}
                        >
                          {CAMERA_MOTION_OPTIONS.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                        </select>
                      </label>
                      <label>
                        <span>Anim Dur{voDurVal > 0 && !scene.anim_duration_override ? " (VO Auto)" : ""}</span>
                        <select
                          value={scene.anim_duration_override ? (Number(scene.anim_duration_seconds) || 4.0) : (voDurVal > 0 ? "auto_vo" : (Number(scene.anim_duration_seconds) || 4.0))}
                          onChange={e => {
                            if (e.target.value === "auto_vo") {
                              setSelectedPlan(curr => curr?.scenes ? ({
                                ...curr,
                                scenes: curr.scenes.map(sc => Number(sc.scene_number) === Number(scene.scene_number) ? { ...sc, anim_duration_override: false } : sc),
                              }) : curr);
                              setPlanDirty(true);
                            } else {
                              const val = Number(e.target.value);
                              setSelectedPlan(curr => curr?.scenes ? ({
                                ...curr,
                                scenes: curr.scenes.map(sc => Number(sc.scene_number) === Number(scene.scene_number) ? { ...sc, anim_duration_seconds: val, anim_duration_override: true } : sc),
                              }) : curr);
                              setPlanDirty(true);
                            }
                          }}
                        >
                          {voDurVal > 0 && (
                            <option value="auto_vo">
                              Auto: {syncedAnimDur.toFixed(1)}s{splitInfo.isSplit ? ` (${splitInfo.clipCount}×${splitInfo.perClipSec.toFixed(1)}s)` : " (VO)"}
                            </option>
                          )}
                          <option value={2.5}>2.5s (Override)</option>
                          <option value={3.5}>3.5s (Override)</option>
                          <option value={4.0}>4.0s (Override)</option>
                          <option value={5.0}>5.0s (Override)</option>
                          <option value={6.0}>6.0s (Override)</option>
                        </select>
                      </label>
                      <label>
                        <span>FPS</span>
                        <select
                          value={Number(scene.anim_fps) || 24}
                          onChange={e => updateSceneField(scene.scene_number, "anim_fps", Number(e.target.value))}
                        >
                          <option value={16}>16</option>
                          <option value={24}>24 Smooth</option>
                        </select>
                      </label>
                    </div>

                    <button
                      className="secondary-btn scene-generate-btn"
                      type="button"
                      onClick={() => generateSceneVideoSmart(scene)}
                      disabled={!sceneImg || isSceneRunning || allScenesBatchBusy || batchAnimateBusy}
                      title={!sceneImg ? "Generate this scene image first" : isPartialVideo ? "Resume missing parts while keeping completed parts" : "Animate with automatic retry & Wan 2.2 fallback"}
                    >
                      {isSceneRunning ? <LoaderCircle className="spin" size={14}/> : batchState?.status === "error" || isPartialVideo ? <RotateCcw size={14}/> : <Film size={14}/>}
                      {isSceneRunning
                        ? (batchState?.progressMessage || animationStatusText || (isLipSync ? "Lip-Syncing…" : "Animating…"))
                        : isPartialVideo
                          ? `Resume Missing Parts (${completedSubCount}/${expectedPartCount})`
                          : batchState?.status === "error"
                            ? (isLipSync ? "Retry Lip-Sync" : "Retry Animate")
                            : hasValidVideo
                              ? (isLipSync ? "Regenerate Lip-Sync" : "Re-animate Scene")
                              : (isLipSync ? "Lip-Sync Scene" : "Animate Scene")}
                    </button>
                  </div>
                  <button
                    className="secondary-btn scene-generate-btn"
                    type="button"
                    onClick={() => enhanceScenePrompt(scene)}
                    disabled={sceneEnhanceBusy === `${sceneKey}:image` || !(scene.visual_prompt || "").trim()}
                    title={skipEnhance ? "Skip Enhance is ON: uses local prompt cache only (no API call on cache miss)" : "Reads local cache first; calls image prompt enhancer on cache miss"}
                  >
                    {sceneEnhanceBusy === `${sceneKey}:image` ? <LoaderCircle className="spin" size={14}/> : <WandSparkles size={14}/>}
                    {sceneEnhanceBusy === `${sceneKey}:image`
                      ? "Enhancing Image Prompt…"
                      : skipEnhance
                        ? "Enhance Image Prompt (Cache Only)"
                        : "Enhance Image Prompt"}
                  </button>
                  <button className="secondary-btn scene-generate-btn" type="button" onClick={() => generateSceneImage(scene)} disabled={!!imageBusy}>
                    {imageBusy === sceneKey ? <LoaderCircle className="spin" size={14}/> : <Image size={14}/>}
                    {imageBusy === sceneKey ? "Generating…" : sceneImg ? "Regenerate image" : "Generate scene image"}
                  </button>

                  <div className="prompt-label-row">
                    <label>IMAGE PROMPT (EDITABLE)</label>
                    <div className="song-label-actions">
                      <button className="text-copy-btn" type="button" onClick={() => enhanceScenePrompt(scene)} disabled={sceneEnhanceBusy === `${sceneKey}:image`}>
                        {sceneEnhanceBusy === `${sceneKey}:image` ? <LoaderCircle className="spin" size={12}/> : <WandSparkles size={12}/>}
                        {sceneEnhanceBusy === `${sceneKey}:image` ? "Enhancing…" : "Enhance Image"}
                      </button>
                      <button className="text-copy-btn" type="button" onClick={() => copyPrompt(scene.visual_prompt || "", sceneKey)}>
                        {copiedPrompt === sceneKey ? <Check size={13}/> : <Copy size={13}/>} {copiedPrompt === sceneKey ? "Copied" : "Copy"}
                      </button>
                      <button
                        className="song-clear-btn"
                        type="button"
                        disabled={!(scene.visual_prompt || "").trim()}
                        onClick={() => {
                          setUndoClear({ field: `scene-img:${sceneKey}`, value: scene.visual_prompt || "" });
                          updateSceneField(scene.scene_number, "visual_prompt", "");
                        }}
                      >
                        <X size={12}/> Clear
                      </button>
                    </div>
                  </div>
                  {undoClear?.field === `scene-img:${sceneKey}` && (
                    <div className="undo-toast" role="status">
                      <span>Scene image prompt cleared.</span>
                      <button
                        type="button"
                        className="text-copy-btn"
                        onClick={() => {
                          updateSceneField(scene.scene_number, "visual_prompt", undoClear.value);
                          setUndoClear(null);
                        }}
                      >
                        Undo
                      </button>
                    </div>
                  )}
                  <textarea
                    className="scene-inline-textarea"
                    value={scene.visual_prompt || ""}
                    onChange={e => { updateSceneField(scene.scene_number, "visual_prompt", e.target.value); if (undoClear?.field === `scene-img:${sceneKey}`) setUndoClear(null); }}
                    rows={3}
                  />

                  <div className="prompt-label-row">
                    <label>ANIMATION PROMPT (EDITABLE)</label>
                    <div className="song-label-actions">
                      <button
                        className="text-copy-btn"
                        type="button"
                        onClick={() => enhanceSceneAnimationPrompt(scene)}
                        disabled={sceneEnhanceBusy === `${sceneKey}:animation` || !(scene.animation_prompt || scene.motion_prompt || "").trim()}
                        title={skipEnhance ? "Skip Enhance is ON: uses local cache only" : "Enhance motion/animation prompt"}
                      >
                        {sceneEnhanceBusy === `${sceneKey}:animation` ? <LoaderCircle className="spin" size={12}/> : <WandSparkles size={12}/>}
                        {sceneEnhanceBusy === `${sceneKey}:animation` ? "Enhancing…" : "Enhance Animation"}
                      </button>
                      <button
                        className="song-clear-btn"
                        type="button"
                        disabled={!(scene.animation_prompt || "").trim()}
                        onClick={() => {
                          setUndoClear({ field: `scene-anim:${sceneKey}`, value: scene.animation_prompt || "" });
                          updateSceneField(scene.scene_number, "animation_prompt", "");
                        }}
                      >
                        <X size={12}/> Clear
                      </button>
                    </div>
                  </div>
                  {undoClear?.field === `scene-anim:${sceneKey}` && (
                    <div className="undo-toast" role="status">
                      <span>Animation prompt cleared.</span>
                      <button
                        type="button"
                        className="text-copy-btn"
                        onClick={() => {
                          updateSceneField(scene.scene_number, "animation_prompt", undoClear.value);
                          setUndoClear(null);
                        }}
                      >
                        Undo
                      </button>
                    </div>
                  )}
                  <textarea
                    className="scene-inline-textarea"
                    value={scene.animation_prompt || ""}
                    onChange={e => { updateSceneField(scene.scene_number, "animation_prompt", e.target.value); if (undoClear?.field === `scene-anim:${sceneKey}`) setUndoClear(null); }}
                    rows={2}
                  />
                  {(() => {
                    const ratioVal = scene.aspect_ratio || selectedPlan?.aspect_ratio || (selectedProject?.format === "reel" ? "9:16" : "16:9");
                    const camAngle = scene.camera_angle || `full-body ${ratioVal} eye-level wide`;
                    const subjCount = Math.max(1, Number(scene.subject_count) || (Array.isArray(scene.character_ids) && scene.character_ids.length) || 1);
                    const negVal = scene.negative_prompt ?? DEFAULT_VIDEO_NEGATIVE_PROMPT;
                    return (
                      <div style={{ display: "grid", gap: "6px", marginTop: "6px" }}>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                          <span className="scene-asset-pill" style={{ borderColor: "#5c4b2c", color: "#f0cf88" }}>
                            Camera Angle: {camAngle}
                          </span>
                          <span className="scene-asset-pill" style={{ borderColor: "#3a3840", color: "#d7d1c7" }}>
                            Subjects: {subjCount}
                          </span>
                        </div>
                        <details style={{ border: "1px solid #353028", borderRadius: "8px", background: "#12100d", padding: "6px 10px" }}>
                          <summary style={{ cursor: "pointer", fontSize: "11px", color: "#c9b898", fontWeight: 600 }}>
                            Negative Prompt (Auto-Protected)
                          </summary>
                          <div style={{ display: "grid", gap: "6px", marginTop: "8px" }}>
                            <textarea
                              className="scene-inline-textarea"
                              rows={2}
                              value={negVal}
                              onChange={e => updateSceneField(scene.scene_number, "negative_prompt", e.target.value)}
                            />
                            <div style={{ display: "flex", justifyContent: "flex-end", gap: "6px" }}>
                              <button
                                type="button"
                                className="text-copy-btn"
                                onClick={() => updateSceneField(scene.scene_number, "negative_prompt", DEFAULT_VIDEO_NEGATIVE_PROMPT)}
                              >
                                <RotateCcw size={12}/> Reset Defaults
                              </button>
                            </div>
                          </div>
                        </details>
                      </div>
                    );
                  })()}
                  <label>ON-SCREEN TEXT</label><p>{scene.on_screen_text}</p>
                  <label>SOUND DESIGN</label><p>{scene.sound_design}</p>
                </article>
              );
            })}</div>
            {(() => {
              const ordered = sortScenesByIndex(selectedPlan.scenes || []);
              const total = ordered.length;
              const vidsReady = ordered.filter(s => {
                const k = normalizeSceneKey(s.scene_number);
                const aud = lookupBySceneKey(sceneAudios, k);
                const vo = Number(s.vo_duration_sec || aud?.metadata?.voiceOverDurationSec || 0);
                const reqParts = !s.anim_duration_override && vo > 5.0
                  ? computeVoSubClipPlan(vo, s.duration_sec || s.duration_seconds || 5, 5.5, k).clipCount
                  : 1;
                return isClipComplete(lookupBySceneKey(animatedClips, k), reqParts);
              }).length;
              const allVideosReady = total > 0 && vidsReady === total;
              const canBuild = allVideosReady || (allowStillOverrideForExport && total > 0);
              return (
                <div className="plan-block" style={{ marginTop: "14px", borderColor: allVideosReady ? "#2f6b4b" : "#5c4b2c" }}>
                  <div className="prompt-label-row" style={{ flexWrap: "wrap", gap: "10px" }}>
                    <div>
                      <label>BUILD COMPLETE STORY VIDEO ({vidsReady} / {total} CLIPS ANIMATED)</label>
                      <p style={{ margin: "4px 0 0", fontSize: "12px", color: "#b7afa2" }}>
                        Export: {selectedProject?.format === "reel" ? "720×1280 on-device (≤45s WASM) · 1080×1920 full HD backend (>45s)" : "1280×720 on-device (≤45s WASM) · 1920×1080 full HD backend (>45s)"} · Transitions &amp; SFX: {autoTransitionsAndSfx ? "ON" : "OFF"} · CTA: {getEffectiveOutroCtaText() || "OFF"}
                      </p>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
                      <label className="vs-inline-select watermark-toggle-label" style={{ cursor: "pointer" }} title="Opt-in HyperFrames HTML/CSS render for listed clips only (never all clips automatically)">
                        <input
                          type="checkbox"
                          checked={hyperframesEnabled}
                          onChange={e => setHyperframesEnabled(e.target.checked)}
                        />
                        <span>HyperFrames (selective clips)</span>
                      </label>
                      {hyperframesEnabled && (
                        <input
                          type="text"
                          value={hyperframesClipList}
                          onChange={e => setHyperframesClipList(e.target.value)}
                          placeholder="e.g. 1, 3A, 5"
                          aria-label="HyperFrames clip numbers or part labels"
                          style={{ width: "130px", padding: "5px 8px", borderRadius: "6px", border: "1px solid #5c4b2c", background: "#14120f", color: "#fff4dc", fontSize: "12px" }}
                        />
                      )}
                      {!allVideosReady && (
                        <label className="vs-inline-select watermark-toggle-label" style={{ cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={allowStillOverrideForExport}
                            onChange={e => setAllowStillOverrideForExport(e.target.checked)}
                          />
                          <span>Override: allow still images for missing clips</span>
                        </label>
                      )}
                      <button
                        type="button"
                        className="primary-btn"
                        disabled={!canBuild || buildFullStoryBusy || renderBusy || mp4Busy}
                        onClick={buildFullStoryMp4}
                      >
                        {buildFullStoryBusy || renderBusy || mp4Busy ? <LoaderCircle className="spin" size={15}/> : <Film size={15}/>}
                        {buildFullStoryBusy || renderBusy || mp4Busy
                          ? `Building ${renderBusy ? renderProgress : mp4Progress}%`
                          : "Complete Story & Download"}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}
            <div className="plan-block">
              <div className="prompt-label-row">
                <label>THUMBNAIL PROMPT &amp; CANVA PRO DESIGN (1280×720)</label>
                <div className="song-label-actions">
                  <button
                    type="button"
                    className="primary-btn"
                    style={{ padding: "5px 10px", fontSize: 12 }}
                    onClick={handleAutoCanvaThumbnail}
                    disabled={!!canvaEditBusyKey || !canvaStatus?.connected}
                    title={canvaStatus?.connected ? "Upload artwork, create Canva 1280×720 design with Hindi title, export PNG & apply automatically" : "Connect Canva Pro first"}
                  >
                    {canvaEditBusyKey === "auto-thumbnail" ? <LoaderCircle className="spin" size={12}/> : <Sparkles size={12}/>}
                    {canvaEditBusyKey === "auto-thumbnail" ? "Creating Canva Thumbnail…" : "Auto-Create Thumbnail via Canva Pro (1-Click)"}
                  </button>
                  {(sceneImages.thumbnail || sceneImages["1"]) && (
                    <button
                      type="button"
                      className="text-copy-btn canva-inline-btn"
                      onClick={() => editAssetInCanvaPro({
                        key: "thumbnail",
                        imageData: sceneImages.thumbnail || sceneImages["1"],
                        title: `${selectedProject?.title || "Sanatan"} · YouTube Thumbnail`,
                        preset: selectedPlan?.canva_preset || (selectedProject?.format === "reel" ? "shorts" : "thumbnail"),
                      })}
                      disabled={!!canvaEditBusyKey}
                    >
                      {canvaEditBusyKey === "thumbnail" ? <LoaderCircle className="spin" size={12}/> : <Palette size={12}/>}
                      {canvaEditBusyKey === "thumbnail" ? "Opening Canva…" : "Edit Thumbnail in Canva Pro"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-copy-btn"
                    onClick={() => {
                      setCanvaImportDefaultTarget("thumbnail");
                      setCanvaImportOpen(true);
                    }}
                  >
                    <Download size={12}/> Import from Canva
                  </button>
                </div>
              </div>
              <p>{selectedPlan.thumbnail_prompt}</p>
              {sceneImages.thumbnail && (
                <img className="scene-image-preview" style={{ marginTop: 10, maxWidth: 420 }} src={sceneImages.thumbnail} alt="Imported Canva Project Thumbnail" loading="lazy"/>
              )}
            </div>
            <div className="plan-block"><label>DESCRIPTION</label><p>{selectedPlan.description}</p></div>
            <div className="plan-block"><label>HASHTAGS</label><p>{(selectedPlan.hashtags || []).join(" ")}</p></div>
            <div className="plan-block"><label>YOUTUBE TAGS</label><p>{(selectedPlan.youtube_tags || []).join(", ")}</p></div>
            <div className="plan-block"><label>EDITING NOTES</label><ul>{(selectedPlan.editing_notes || []).map((note,index) => <li key={index}>{note}</li>)}</ul></div>
          </div>}
          {selectedProject && (
            <div className="note-card"><Sparkles size={17}/><div><strong>Production settings</strong><p>{selectedProject.language} · {selectedProject.format === "reel" ? "9:16 vertical Reel" : "16:9 YouTube"} · {selectedProject.duration_seconds} seconds · {selectedProject.style}</p></div></div>
          )}
        </section>}

        {active === "projects" && !selectedProject && <section className="content">
          <div className="page-heading"><div className="eyebrow"><span/> YOUR WORKSPACE</div><h1>My <em>projects.</em></h1><p>Every production brief, in one place.</p>{projects.length > 0 && <button className="secondary-btn" type="button" onClick={deleteAllProjects} disabled={busy}><Trash2 size={15}/>{busy ? "Cleaning..." : "Delete all old projects"}</button>}{notice && <p role="status">{notice}</p>}</div>
          {projects.length === 0 ? <div className="empty-state"><Film size={34}/><h3>No projects yet</h3><p>Your saved video projects will appear here.</p><button className="primary-btn" onClick={() => setActive("create")}><Plus size={16}/> Create your first project</button></div> :
            <div className="project-list">{projects.map(project => <article className="project-row" key={project.id} role="button" tabIndex={0} onClick={() => openProject(project)} onKeyDown={event => {if(event.key === "Enter" || event.key === " ") {event.preventDefault();openProject(project);}}} aria-label={`Open project ${project.title}`}><div className="project-thumb"><Clapperboard size={22}/></div><div className="project-info"><strong>{project.title}</strong><span>{project.topic}</span><small>{project.language} · {project.format === "reel" ? "9:16 Reel" : "16:9 YouTube"} · {project.duration_seconds}s</small></div><span className="draft-status"><Clock3 size={13}/> Brief saved</span></article>)}</div>}
        </section>}

        {active === "visuals" && <VisualAnimationStudio mediaStatus={mediaStatus} />}
        {active === "captions" && (
          <AddCaptionStudio
            storyboardVideoBlob={webmBlob}
            storyboardTitle={selectedPlan?.title || selectedProject?.title || ""}
            storyboardCaptionScript={(selectedPlan?.scenes || []).map(s => String(s.dialogue_hindi ?? s.narration ?? "").trim()).filter(Boolean).join("\n")}
          />
        )}
        {(active === "voiceover" || active === "extract-audio") && <VoiceoverStudio initialSection={active === "extract-audio" ? "extract-audio" : ""} />}
        {active === "songs" && <SongsStudio />}

        {active === "sounds" && <section className="content">
          <div className="page-heading"><div className="eyebrow"><span/> AUDIO PRODUCTION</div><h1>Sound <em>effects.</em></h1><p>Create, preview and keep reusable sound effects here. Add them to a project later from its storyboard.</p></div>
          <SoundEffectsPanel effects={librarySoundEffects} onChange={updateLibrarySoundEffects}/>
        </section>}

        {active === "pipeline" && <section className="content">
          <div className="page-heading"><div className="eyebrow"><span/> PRODUCTION ENGINE</div><h1>The creative <em>pipeline.</em></h1><p>Live status across script planning, multi-provider image generation, async I2V animation, and export.</p></div>
          <div className="pipeline-list">
            {[
              [
                WandSparkles,
                "01",
                "Script & storyboard + AI Prompt Enhancer",
                mediaStatus?.prompt_enhancer_configured
                  ? "Gemini script planner & built-in devotional prompt enhancer ready"
                  : "Gemini planner checking status",
                true,
              ],
              [
                Image,
                "02",
                "Multi-Provider Scene Artwork & 4K Upscaler",
                mediaStatus
                  ? `Qwen-Image (HF ZeroGPU 5x) → FLUX.1-dev → Gemini Image → Cloudflare Backup · 6 style presets`
                  : "Checking /api/media/status...",
                Boolean(mediaStatus?.image_generation_configured),
              ],
              [
                Film,
                "03",
                "Async AI Scene Animation (LTX-2 / Wan 2.2)",
                mediaStatus
                  ? `${mediaStatus.ai_video_model || "LTX-2 / Wan 2.2"} async job queue · ${(mediaStatus.camera_motions || []).length} camera motions · 16/24 FPS smoothing`
                  : "Async LTX-2 / Wan 2.2 animation engine",
                Boolean(mediaStatus?.ai_video_provider_integrated),
              ],
              [
                AudioLines,
                "04",
                "Voiceover, Hindi Toddler Cloning & Bhajan Audio",
                mediaStatus?.voiceover_generation_configured
                  ? "Gemini TTS + Zero-Shot Hindi Toddler Cloning (Boy 3–4 yrs / Baby Girl 2 yrs) + Sonex Pāṇini + Songs & SFX ready"
                  : "Zero-Shot Hindi Cloning + Songs & SFX ready (set GEMINI_API_KEY for Gemini TTS)",
                Boolean(mediaStatus?.voiceover_generation_configured),
              ],
              [
                Clapperboard,
                "05",
                "AI Video Clip + WebM/MP4 + 5 TB Google Drive Auto-Save",
                driveStatus?.connected
                  ? "Renders WebM/H.264 MP4 & streams 1 MB chunks to Sanatan AI Studio/ in Google Drive"
                  : "Renders real AI-animated video clips & synced audio into WebM and H.264 MP4",
                true,
              ],
            ].map(([Icon,num,title,desc,ready]) => (
              <div className="pipeline-row" key={num}>
                <div className="pipeline-number">{num}</div>
                <div className="pipeline-icon"><Icon size={19}/></div>
                <div className="pipeline-text"><strong>{title}</strong><span>{desc}</span></div>
                <span className={ready ? "draft-status" : "planned"}>{ready ? "CONNECTED" : "SETUP NEEDED"}</span>
              </div>
            ))}
          </div>
        </section>}

        <footer className="footer"><span>© SANATAN AI VIDEO STUDIO</span><span>BUILT FOR DEVOTIONAL STORYTELLING</span></footer>
      </main>

      {settingsOpen && (
        <div className="settings-drawer-backdrop" role="dialog" aria-modal="true" aria-label="Workspace Settings and Google Drive">
          <div className="settings-drawer">
            <div className="settings-drawer-head">
              <div>
                <div className="eyebrow"><span/> WORKSPACE &amp; CLOUD SYNC</div>
                <h2>Settings &amp; 5 TB Google Drive</h2>
              </div>
              <button type="button" className="icon-btn" onClick={() => setSettingsOpen(false)} aria-label="Close settings">
                <X size={20}/>
              </button>
            </div>

            <form className="settings-card" onSubmit={saveWorkspaceToken}>
              <label className="field-label">PRIVATE STUDIO ACCESS KEY (X-STUDIO-ACCESS-TOKEN)</label>
              <p className="settings-help">Stored securely on this device only. No browser prompts on startup.</p>
              <div className="settings-row">
                <input
                  type="password"
                  className="text-input"
                  value={tokenInput}
                  onChange={e => setTokenInput(e.target.value)}
                  placeholder="Enter your STUDIO_ACCESS_TOKEN"
                  autoComplete="off"
                />
              </div>
              <div className="settings-actions">
                <button type="submit" className="primary-btn"><Save size={14}/> Save Key &amp; Connect</button>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={async () => {
                    await clearStudioAccessToken();
                    setTokenInput("");
                    setAuthNeeded(true);
                  }}
                >
                  Clear Key
                </button>
              </div>
            </form>

            <div className="settings-card">
              <div className="settings-drive-head">
                <div>
                  <label className="field-label">5 TB GOOGLE DRIVE AUTO-SAVE</label>
                  <p className="settings-help">
                    {driveStatus?.connected
                      ? `Connected${driveStatus.account_email ? ` as ${driveStatus.account_email}` : ""}. All images, AI animations, Hindi voiceovers, songs & final MP4 exports auto-stream under Sanatan AI Studio/.`
                      : "Connect your Google Drive once. Uses official OAuth2 drive.file scope with 1 MB chunked resumable streaming."}
                  </p>
                </div>
                <span className={`drive-pill ${driveStatus?.connected ? "connected" : ""}`}>
                  {driveStatus?.connected ? <Cloud size={13}/> : <CloudOff size={13}/>}
                  <span>{driveStatus?.connected ? "Auto-Save ON" : "Not Connected"}</span>
                </span>
              </div>

              <div className="settings-uri-box">
                <small>Authorized Google Cloud OAuth Redirect URI:</small>
                <div className="settings-uri-row">
                  <code>{`${API.replace(/\/$/, "")}/api/drive/auth/callback`}</code>
                  <button
                    type="button"
                    className="text-copy-btn"
                    onClick={() => copyPrompt(`${API.replace(/\/$/, "")}/api/drive/auth/callback`, "redirect-uri")}
                  >
                    {copiedPrompt === "redirect-uri" ? <Check size={12}/> : <Copy size={12}/>} Copy
                  </button>
                </div>
              </div>

              {driveError && <div className="notice"><AlertCircle size={15}/>{driveError}</div>}

              <div className="settings-actions">
                {driveStatus?.connected ? (
                  <>
                    <button type="button" className="secondary-btn" onClick={loadDriveStatusAndAssets} disabled={driveBusy}>
                      <RefreshCw size={14}/> Refresh Drive Sync
                    </button>
                    <button type="button" className="secondary-btn" onClick={disconnectGoogleDrive} disabled={driveBusy}>
                      <CloudOff size={14}/> Disconnect Drive
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={connectGoogleDrive}
                    disabled={driveBusy || driveStatus?.oauth_configured === false}
                  >
                    {driveBusy ? <LoaderCircle className="spin" size={14}/> : <Cloud size={14}/>}
                    {driveStatus?.oauth_configured === false ? "Set GOOGLE_CLIENT_ID / SECRET on Render" : "Connect Google Drive"}
                  </button>
                )}
              </div>

              {driveStatus?.connected && (
                <div className="drive-assets-section">
                  <label className="field-label">RECENT DRIVE-SYNCED ASSETS ({driveAssets.length})</label>
                  {driveAssets.length === 0 ? (
                    <p className="settings-help">Generate any image, song, voiceover, or MP4 and it will appear here across your phone, tablet, and desktop.</p>
                  ) : (
                    <div className="drive-assets-list">
                      {driveAssets.map(asset => (
                        <div className="drive-asset-row" key={asset.id}>
                          <div className="drive-asset-meta">
                            <strong>{asset.file_name}</strong>
                            <small>{asset.source_studio} · {asset.asset_type} {asset.size_bytes ? `· ${Math.max(1, Math.round(asset.size_bytes / 1024))} KB` : ""}</small>
                          </div>
                          <div className="drive-asset-actions">
                            <button type="button" className="text-copy-btn" onClick={() => downloadDriveAsset(asset)}>
                              <Download size={12}/> Download
                            </button>
                            {asset.web_view_link && (
                              <a className="text-copy-btn" href={asset.web_view_link} target="_blank" rel="noreferrer">
                                <ExternalLink size={12}/> Drive
                              </a>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="settings-card">
              <div className="settings-drive-head">
                <div>
                  <label className="field-label">TOKEN & RETRY OPTIMIZATION</label>
                  <p className="settings-help">
                    Fine-tune API usage to minimize redundant calls and save ZeroGPU quota.
                  </p>
                </div>
              </div>

              <div className="settings-row" style={{ marginTop: '12px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={skipEnhance}
                    onChange={(e) => setSkipEnhance(e.target.checked)}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span>Skip Enhance (use local prompt cache only)</span>
                </label>
                <p className="settings-help" style={{ marginLeft: '26px', marginTop: '4px' }}>
                  When enabled, scene prompts are cached locally and enhancement API calls are skipped entirely for unchanged prompts.
                </p>
              </div>

              <div className="settings-row" style={{ marginTop: '16px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={imageApprovalGate}
                    onChange={(e) => setImageApprovalGate(e.target.checked)}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span>Image Approval Gate (require approval before video generation)</span>
                </label>
                <p className="settings-help" style={{ marginLeft: '26px', marginTop: '4px' }}>
                  When enabled, images must be manually approved before video generation proceeds, preventing wasted video credits on bad frames.
                </p>
              </div>
            </div>

            <div className="settings-card">
              <div className="settings-drive-head">
                <div>
                  <label className="field-label">CANVA PRO STUDIO (OAUTH 2.0 PKCE)</label>
                  <p className="settings-help">
                    {canvaStatus?.connected
                      ? `Connected to Canva Pro${canvaStatus.profile_name ? ` as ${canvaStatus.profile_name}` : ""}. Edit generated frames/thumbnails directly in Canva & re-import PNG/JPG/MP4.`
                      : "Authorize Canva Connect API to upload deity frames, open custom 1280×720 or 1920×1080 templates in Canva Pro, and import finished exports."}
                  </p>
                </div>
                <span className={`drive-pill ${canvaStatus?.connected ? "connected" : ""}`}>
                  <Palette size={13}/>
                  <span>{canvaStatus?.connected ? "Connected to Canva Pro" : "Not Connected"}</span>
                </span>
              </div>

              <div className="settings-uri-box">
                <small>Authorized Canva OAuth Redirect URI:</small>
                <div className="settings-uri-row">
                  <code>{`${API.replace(/\/$/, "")}/api/canva/auth/callback`}</code>
                  <button
                    type="button"
                    className="text-copy-btn"
                    onClick={() => copyPrompt(`${API.replace(/\/$/, "")}/api/canva/auth/callback`, "canva-redirect-uri")}
                  >
                    {copiedPrompt === "canva-redirect-uri" ? <Check size={12}/> : <Copy size={12}/>} Copy
                  </button>
                </div>
              </div>

              {canvaError && <div className="notice"><AlertCircle size={15}/>{canvaError}</div>}

              <div className="settings-actions">
                {canvaStatus?.connected ? (
                  <>
                    <button type="button" className="primary-btn" onClick={() => { setSettingsOpen(false); setCanvaImportDefaultTarget("thumbnail"); setCanvaImportOpen(true); }}>
                      <Download size={14}/> Import from Canva
                    </button>
                    <button type="button" className="secondary-btn" onClick={loadCanvaStatus} disabled={canvaBusy}>
                      <RefreshCw size={14}/> Refresh Canva
                    </button>
                    <button type="button" className="secondary-btn" onClick={disconnectCanva} disabled={canvaBusy}>
                      <Palette size={14}/> Disconnect Canva
                    </button>
                  </>
                ) : (
                  <a className="primary-btn canva-connect-link" href={buildCanvaLoginUrl(API)}>
                    <Palette size={14}/> Connect Canva Pro
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <CanvaImportModal
        open={canvaImportOpen}
        onClose={() => setCanvaImportOpen(false)}
        apiBase={API}
        canvaConnected={Boolean(canvaStatus?.connected)}
        defaultTarget={canvaImportDefaultTarget}
        targetOptions={[
          { id: "thumbnail", label: "Project Thumbnail Slot (PNG/JPG)" },
          ...((selectedPlan?.scenes || []).map(sc => ({
            id: `scene:${sc.scene_number}`,
            label: `Scene ${sc.scene_number} Image${sc.title ? ` · ${sc.title}` : ""}`,
          }))),
          ...((selectedPlan?.scenes || []).map(sc => ({
            id: `clip:${sc.scene_number}`,
            label: `Scene ${sc.scene_number} Timeline Clip (MP4)`,
          }))),
        ]}
        onImportAsset={handleImportCanvaAsset}
      />
    </div>
  );
}

export default App;
