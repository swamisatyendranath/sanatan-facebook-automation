import { useEffect, useRef, useState } from "react";
import {
  CAMERA_MOTION_OPTIONS,
  IMAGE_ASPECT_RATIOS,
  IMAGE_MODEL_CHOICES,
  IMAGE_STYLE_PRESETS,
  VIDEO_ENGINE_CHOICES,
  buildDescriptiveFileName,
  createRequestTimeoutSignal,
  exportMediaFile,
  formatApiError,
  probeVideoMetadata,
  resizeImageDataUrl,
  resolve4kTargetDimensions,
  saveBlobToGoogleDrive,
  studioFetch,
  submitAndPollAnimationJob,
  submitAndPollSeamless10sAnimationJob,
  upscaleVideoTo4k,
} from "./studioApi.js";
import {
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  Film,
  Image,
  LoaderCircle,
  Palette,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  WandSparkles,
  X,
  ZoomIn,
} from "lucide-react";
import {
  CANVA_DESIGN_PRESETS,
  CanvaImportModal,
  CanvaProBar,
  sendAssetToCanvaEditor,
} from "./CanvaProStudio.jsx";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";
const GALLERY_DB = "sanatan-studio-visuals";
const GALLERY_STORE = "gallery";

const TEMP_TEST_PROMPTS = [
  {
    id: "shiva_portrait",
    label: "Lord Shiva — Divine Portrait",
    prompt: "An unmistakably male, authentic depiction of Lord Shiva (Mahadev), the supreme Hindu deity, shown as a powerful yet serene divine presence, mature masculine facial structure, calm compassionate eyes, natural realistic human skin with fine pores and subtle texture, clearly visible sacred white Tripundra with central third eye, deep blue Neelkanth throat, long dark matted jata adorned with a delicate crescent moon and a subtle stream of Ganga, sacred Rudraksha malas, Vasuki cobra resting naturally around the neck, traditional tiger-skin garment with dignified saffron cloth, seated in meditation on Mount Kailash, refined sacred atmosphere, photorealistic live-action Indian mythological feature-film still, physically believable anatomy, authentic traditional iconography, cinematic natural lighting, detailed but restrained divine aura, shot on a high-end cinema camera, lifelike proportions, premium color grading. Lord Shiva must read immediately as the male deity Mahadev, not as a human monk, sadhu, generic yogi, or woman.",
    negative: "female, woman, goddess, feminine face, androgynous face, generic monk, sadhu, ordinary yogi, human ascetic, modern clothing, bald head, short hair, missing third eye, missing Tripundra, missing crescent moon, missing blue throat, plastic skin, wax figure, mannequin, CGI, video game render, cartoon, anime, illustration, oversmoothed face, artificial muscles, distorted anatomy, extra fingers, malformed hands, duplicate limbs, blurry, low detail, text, logo, watermark"
  },
  {
    id: "shiva_cinema",
    label: "Lord Shiva — Mythological Cinema",
    prompt: "A grand live-action mythological cinema scene featuring Lord Shiva (Mahadev), unmistakably the male Hindu deity, standing majestically on the windswept heights of Mount Kailash beneath a vast dramatic Himalayan sky, mature masculine face and powerful natural human physique, serene but commanding divine expression, clearly visible Tripundra and third eye, blue Neelkanth throat, flowing dark matted jata with crescent moon and Ganga, Rudraksha ornaments, Vasuki cobra, traditional tiger-skin and sacred cloth, realistic fabric and hair movement, atmospheric mountain mist, authentic Indian sacred visual language, photographed as a frame from a premium big-budget Indian mythological feature film, practical cinematic lighting, realistic skin texture and pores, anatomically correct body and hands, physically grounded proportions, rich yet natural color grade, subtle volumetric light, detailed environment, lifelike photorealism. Preserve Shiva's unmistakable masculine deity identity; do not reinterpret him as a generic ascetic.",
    negative: "female, woman, goddess, feminine body, androgynous face, generic monk, sadhu, ordinary yogi, modern guru, bald head, short hair, missing Shiva iconography, plastic skin, waxy face, rubber body, bodybuilder exaggeration, glossy CGI, 3D render, video game art, cartoon, anime, painting, illustration, fantasy armor, modern clothes, distorted anatomy, extra limbs, extra fingers, malformed hands, duplicate face, blur, low resolution, text, logo, watermark"
  },
  {
    id: "durga_portrait",
    label: "Maa Durga — Divine Portrait",
    prompt: "An unmistakably female, majestic and compassionate depiction of Maa Durga, the Hindu Divine Mother, with a dignified mature feminine face, natural realistic skin texture and lifelike proportions, expressive serene eyes, traditional red and gold Banarasi silk sari, authentic gold temple jewellery, ornate traditional crown, subtle red bindi and sacred tilak, radiant yet gentle divine presence, seated regally on a powerful natural-looking lion, a balanced traditional depiction of her multiple arms holding sacred attributes with anatomically coherent hands, richly detailed Indian temple architecture softly visible behind her, premium live-action Indian mythological feature-film still, photorealistic human facial detail, realistic silk, metal and hair textures, cinematic warm key light, natural shadow, refined devotional atmosphere, restrained golden aura, elegant high-end color grading. She must be clearly recognizable as Maa Durga, the female Divine Mother, not a generic model or fantasy queen.",
    negative: "male, man, masculine face, generic fashion model, generic queen, western fantasy armor, modern clothing, plastic skin, wax figure, mannequin, CGI, video game render, cartoon, anime, illustration, oversmoothed face, exaggerated beauty filter, malformed arms, incorrectly fused arms, extra fingers, missing fingers, duplicated hands, distorted lion, blurry face, low detail, text, logo, watermark"
  }
];

function openGalleryDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(GALLERY_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(GALLERY_STORE)) {
        req.result.createObjectStore(GALLERY_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadGalleryItems() {
  try {
    const db = await openGalleryDB();
    const rows = await new Promise((resolve, reject) => {
      const req = db.transaction(GALLERY_STORE, "readonly").objectStore(GALLERY_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 24);
  } catch {
    return [];
  }
}

async function persistGalleryItem(item) {
  try {
    const db = await openGalleryDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(GALLERY_STORE, "readwrite");
      tx.objectStore(GALLERY_STORE).put(item);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore storage quota issues so UI remains functional.
  }
}

async function deleteGalleryItem(id) {
  try {
    const db = await openGalleryDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(GALLERY_STORE, "readwrite");
      tx.objectStore(GALLERY_STORE).delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore delete failures cleanly.
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read selected file."));
    reader.readAsDataURL(file);
  });
}

export default function VisualAnimationStudio({ mediaStatus }) {
  const animSectionRef = useRef(null);

  const [prompt, setPrompt] = useState(
    "Lord Shiva seated calmly in deep meditation on snow-clad Mount Kailash at dawn, golden diya rays illuminating crescent moon and trishula beside him"
  );
  const [testPromptChoice, setTestPromptChoice] = useState("");
  const [stylePreset, setStylePreset] = useState("photorealistic_mythology");
  const [modelChoice, setModelChoice] = useState("auto");
  const [aspectRatio, setAspectRatio] = useState("9:16");
  const [guidance, setGuidance] = useState(4.5);
  const [negativePrompt, setNegativePrompt] = useState("");
  const [seed, setSeed] = useState(108);
  const [useRandomSeed, setUseRandomSeed] = useState(true);
  const [referenceImages, setReferenceImages] = useState([]);
  const [referenceWeight, setReferenceWeight] = useState(0.75);

  const [enhanceBusy, setEnhanceBusy] = useState(false);
  const [enhanceInfo, setEnhanceInfo] = useState(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [upscaleBusy, setUpscaleBusy] = useState(false);
  const [imageError, setImageError] = useState("");
  const [hfTokenStatus, setHfTokenStatus] = useState(null);
  const [activeImage, setActiveImage] = useState(null);
  const [gallery, setGallery] = useState([]);

  // Animation panel state
  const [animSourceUrl, setAnimSourceUrl] = useState("");
  const [motionPrompt, setMotionPrompt] = useState(
    "Gentle breeze lifts sacred saffron robe while golden brass diya flames flicker softly"
  );
  const [videoEngine, setVideoEngine] = useState("auto_cinematic");
  const [cameraMotion, setCameraMotion] = useState("dolly_push_in");
  const [animDurationMode, setAnimDurationMode] = useState("5s");
  const [animDuration, setAnimDuration] = useState(5.0);
  const [animFps, setAnimFps] = useState(24);
  const [motionStrength, setMotionStrength] = useState(0.65);
  const [animSeed, setAnimSeed] = useState(42);
  const [animBusy, setAnimBusy] = useState(false);
  const [animStatus, setAnimStatus] = useState(null);
  const [animError, setAnimError] = useState("");
  const [animResult, setAnimResult] = useState(null);
  const [upscaleVideoAspect, setUpscaleVideoAspect] = useState("auto");
  const [upscaleVideoBoost, setUpscaleVideoBoost] = useState(true);
  const [upscaleVideoSource, setUpscaleVideoSource] = useState(null);
  const [upscaleVideoBusy, setUpscaleVideoBusy] = useState(false);
  const [upscaleVideoStatus, setUpscaleVideoStatus] = useState("");
  const [upscaleVideoProgress, setUpscaleVideoProgress] = useState(0);
  const [upscaleVideoError, setUpscaleVideoError] = useState("");
  const [upscaleVideoResult, setUpscaleVideoResult] = useState(null);
  const [upscaleExportBusy, setUpscaleExportBusy] = useState(false);
  const [upscaleExportStatus, setUpscaleExportStatus] = useState("");
  const [upscaleExportToast, setUpscaleExportToast] = useState("");
  const [upscaleExportError, setUpscaleExportError] = useState("");
  const [undoClear, setUndoClear] = useState(null);
  const [canvaStatus, setCanvaStatus] = useState({ configured: true, connected: false, profile_name: "" });
  const [canvaBusy, setCanvaBusy] = useState(false);
  const [canvaError, setCanvaError] = useState("");
  const [canvaPreset, setCanvaPreset] = useState("thumbnail");
  const [canvaLastEditUrl, setCanvaLastEditUrl] = useState("");
  const [canvaImportOpen, setCanvaImportOpen] = useState(false);

  async function loadCanvaStatus() {
    try {
      const res = await studioFetch(`${API}/api/canva/status`);
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      setCanvaStatus(data);
    } catch { /* ignore */ }
  }

  async function disconnectCanva() {
    setCanvaBusy(true);
    setCanvaError("");
    try {
      await studioFetch(`${API}/api/canva/disconnect`, { method: "POST" });
      await loadCanvaStatus();
    } catch (err) {
      setCanvaError(err?.message || "Could not disconnect Canva.");
    } finally {
      setCanvaBusy(false);
    }
  }

  async function openInCanvaPro({ imageData = "", videoUrl = "", title = "Sanatan Studio Visual" }) {
    if (canvaBusy) return;
    setCanvaBusy(true);
    setCanvaError("");
    try {
      const res = await sendAssetToCanvaEditor({
        apiBase: API,
        imageData,
        videoUrl,
        title,
        preset: canvaPreset,
      });
      if (res?.edit_url) setCanvaLastEditUrl(res.edit_url);
      if (res?.popupBlocked) {
        setCanvaError("Canva design created — click 'Open in Canva Pro Editor' above to launch.");
      }
    } catch (err) {
      setCanvaError(formatApiError(err?.message || err, "Failed to send artwork to Canva Pro."));
    } finally {
      setCanvaBusy(false);
    }
  }

  async function handleImportFromCanva({ design, format, dataUrl, targetSlot }) {
    if (format === "mp4" || targetSlot === "anim-result") {
      setAnimResult(prev => {
        if (prev?.videoBlobUrl && prev.videoBlobUrl.startsWith("blob:")) {
          try { URL.revokeObjectURL(prev.videoBlobUrl); } catch {}
        }
        return {
          videoUrl: dataUrl,
          model: "Canva Pro Export",
          fps: 24,
          duration_seconds: "Custom",
          resolution_note: `Imported from Canva design "${design?.title || "Design"}" (MP4)`,
        };
      });
      return;
    }
    const item = {
      id: `canva-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      dataUrl,
      provider: "Canva Pro",
      model: format.toUpperCase(),
      stylePreset: "Canva Import",
      imageSize: design?.width && design?.height ? `${design.width}×${design.height}` : "High-Res",
      aspectRatio,
      seed: 0,
      createdAt: Date.now(),
    };
    await persistGalleryItem(item);
    setGallery(curr => [item, ...curr].slice(0, 24));
    setActiveImage(item);
    if (targetSlot === "anim-source") {
      setAnimSourceUrl(dataUrl);
    }
  }

  function resetImageWorkspace() {
    setPrompt("");
    setNegativePrompt("");
    setTestPromptChoice("");
    setStylePreset("photorealistic_mythology");
    setModelChoice("auto");
    setAspectRatio("9:16");
    setGuidance(4.5);
    setReferenceWeight(0.75);
    setSeed(108);
    setUseRandomSeed(true);
    setEnhanceInfo(null);
    setUndoClear(null);
  }

  function resetAnimationWorkspace() {
    setMotionPrompt("");
    setVideoEngine("auto_cinematic");
    setCameraMotion("dolly_push_in");
    setAnimDurationMode("5s");
    setAnimDuration(5.0);
    setAnimFps(24);
    setMotionStrength(0.65);
    setAnimSeed(42);
    setUndoClear(null);
  }

  useEffect(() => {
    loadCanvaStatus();
    loadGalleryItems().then(items => {
      setGallery(items);
      if (items.length && !activeImage) {
        setActiveImage(items[0]);
      }
    });
  }, []);

  useEffect(() => {
    let alive = true;
    let timer;
    const refresh = async () => {
      try {
        const response = await studioFetch(`${API}/api/media/tokens-status`);
        const data = await response.json().catch(() => ({}));
        if (response.ok && alive) setHfTokenStatus(data);
      } catch { /* keep the last known status */ }
    };
    refresh();
    timer = window.setInterval(refresh, imageBusy ? 1800 : 12000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [imageBusy]);

  const upscaleUrlsCleanupRef = useRef({ srcUrl: "", outUrl: "" });
  useEffect(() => {
    upscaleUrlsCleanupRef.current = {
      srcUrl: upscaleVideoSource?.url || "",
      outUrl: upscaleVideoResult?.videoUrl || "",
    };
  }, [upscaleVideoSource, upscaleVideoResult]);
  useEffect(() => () => {
    const { srcUrl, outUrl } = upscaleUrlsCleanupRef.current;
    if (srcUrl?.startsWith("blob:")) {
      try { URL.revokeObjectURL(srcUrl); } catch {}
    }
    if (outUrl?.startsWith("blob:")) {
      try { URL.revokeObjectURL(outUrl); } catch {}
    }
  }, []);

  async function handleReferenceUpload(event) {
    const files = Array.from(event.target.files || []).slice(0, Math.max(0, 4 - referenceImages.length));
    event.target.value = "";
    if (!files.length) return;
    setImageError("");
    try {
      const prepared = [];
      for (const file of files) {
        const rawUrl = await readFileAsDataUrl(file);
        const compressed = await resizeImageDataUrl(rawUrl, 512, 0.86);
        const label = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 48) || "Character";
        prepared.push({ id: `${Date.now()}-${Math.random()}`, dataUrl: compressed, label });
      }
      setReferenceImages(curr => [...curr, ...prepared].slice(0, 4));
    } catch (err) {
      setImageError(err.message || "Could not prepare reference image.");
    }
  }

  function applyTestPrompt(value) {
    setTestPromptChoice(value);
    const preset = TEMP_TEST_PROMPTS.find(item => item.id === value);
    if (!preset) return;
    setPrompt(preset.prompt);
    setNegativePrompt(preset.negative);
    setEnhanceInfo(null);
    setImageError("");
  }

  async function handleEnhancePrompt() {
    if (!prompt.trim() || enhanceBusy) return;
    setEnhanceBusy(true);
    setImageError("");
    try {
      const res = await studioFetch(`${API}/api/studio/images/enhance-prompt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: prompt.trim(),
          style_preset: stylePreset,
          aspect_ratio: aspectRatio,
          language: "Hindi",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(formatApiError(data, "Could not enhance prompt."));
      if (data.enhanced_prompt) setPrompt(data.enhanced_prompt);
      if (data.negative_prompt && !negativePrompt.trim()) setNegativePrompt(data.negative_prompt);
      setEnhanceInfo(data);
    } catch (err) {
      setImageError(formatApiError(err?.message || err, "Prompt enhancement failed."));
    } finally {
      setEnhanceBusy(false);
    }
  }

  async function handleGenerateImage(event) {
    event?.preventDefault();
    if (!prompt.trim() || imageBusy) return;
    setImageBusy(true);
    setImageError("");
    const activeSeed = useRandomSeed ? Math.floor(Math.random() * 1_000_000) : Number(seed) || 108;
    const requestSignal = createRequestTimeoutSignal(300_000);
    try {
      const res = await studioFetch(`${API}/api/studio/images/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: requestSignal,
        body: JSON.stringify({
          prompt: prompt.trim(),
          aspect_ratio: aspectRatio,
          style_preset: stylePreset,
          model_choice: modelChoice,
          guidance: Number(guidance),
          negative_prompt: negativePrompt.trim(),
          seed: activeSeed,
          reference_images: referenceImages.map(item => item.dataUrl),
          reference_labels: referenceImages.map(item => item.label),
          reference_weight: Number(referenceWeight),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(formatApiError(data, "Image generation failed."));
      const dataUrl = `data:${data.mime_type || "image/png"};base64,${data.image_data}`;
      const record = {
        id: `img-${Date.now()}`,
        dataUrl,
        prompt: prompt.trim(),
        stylePreset,
        aspectRatio,
        provider: data.provider,
        model: data.model,
        imageSize: data.image_size,
        fallbackUsed: Boolean(data.fallback_used),
        requestedChoice: data.model_choice || modelChoice,
        primaryError: data.primary_error || "",
        seed: data.seed ?? activeSeed,
        createdAt: Date.now(),
      };
      setActiveImage(record);
      await persistGalleryItem(record);
      setGallery(curr => [record, ...curr].slice(0, 24));
    } catch (err) {
      setImageError(formatApiError(err?.message || err, "Could not generate image."));
    } finally {
      setImageBusy(false);
    }
  }

  async function handleUpscale(scale) {
    if (!activeImage?.dataUrl || upscaleBusy) return;
    setUpscaleBusy(true);
    setImageError("");
    try {
      const res = await studioFetch(`${API}/api/studio/images/upscale`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_data: activeImage.dataUrl, scale }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(formatApiError(data, "Upscale failed."));
      const dataUrl = `data:${data.mime_type || "image/png"};base64,${data.image_data}`;
      const updated = {
        ...activeImage,
        id: `img-up-${Date.now()}`,
        dataUrl,
        imageSize: data.width && data.height ? `${data.width}x${data.height}` : `${scale}x Upscaled`,
        provider: `${data.provider} (${scale}x)`,
        model: data.upscaler_mode || `${scale}x`,
        createdAt: Date.now(),
      };
      setActiveImage(updated);
      await persistGalleryItem(updated);
      setGallery(curr => [updated, ...curr].slice(0, 24));
    } catch (err) {
      setImageError(err.message || "Image upscale failed.");
    } finally {
      setUpscaleBusy(false);
    }
  }

  function sendToAnimation(imageUrl) {
    if (!imageUrl) return;
    setAnimSourceUrl(imageUrl);
    setAnimError("");
    animSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function downloadActiveImage() {
    if (!activeImage?.dataUrl) return;
    await exportMediaFile({
      dataUrl: activeImage.dataUrl,
      fileName: buildDescriptiveFileName({
        prefix: "SanatanArt",
        title: activeImage.prompt?.slice(0, 48),
        fallback: activeImage.stylePreset || "Artwork",
        ext: "png",
      }),
      title: "Sanatan Sacred Artwork",
    });
  }

  async function handleChatGPTImport(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) {
      setImageError("Please choose a PNG, JPG, WEBP or GIF image.");
      return;
    }
    setImageError("");
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const now = new Date();
      const pad = value => String(value).padStart(2, "0");
      const dateFolder = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const timeStamp = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
      const extension = file.name.split(".").pop()?.toLowerCase() || "png";
      const record = {
        id: `chatgpt-${now.getTime()}`,
        dataUrl,
        prompt: "Imported from ChatGPT",
        stylePreset: "chatgpt_import",
        aspectRatio: "original",
        provider: "ChatGPT (manual import)",
        model: "Downloaded image",
        imageSize: `${file.type || "image"} · ${Math.round(file.size / 1024)} KB`,
        sourceFileName: file.name,
        folderDate,
        fileName: `${timeStamp}_chatgpt-image.${extension}`,
        createdAt: now.getTime(),
      };
      await persistGalleryItem(record);
      setGallery(curr => [record, ...curr].slice(0, 24));
      setActiveImage(record);
      setAnimSourceUrl(dataUrl);
      setAnimError("");
    } catch (err) {
      setImageError(err.message || "Could not import this ChatGPT image.");
    }
  }

  async function handleAnimSourceUpload(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setAnimError("");
    try {
      const rawUrl = await readFileAsDataUrl(file);
      setAnimSourceUrl(rawUrl);
    } catch (err) {
      setAnimError(err.message || "Could not load animation source image.");
    }
  }

  async function handleAnimate(event) {
    event?.preventDefault();
    const srcImage = animSourceUrl || activeImage?.dataUrl;
    if (!srcImage || animBusy) return;
    setAnimBusy(true);
    setAnimError("");
    setAnimResult(null);
    const is10sSeamless = animDurationMode === "10s";
    setAnimStatus({
      status: "queued",
      progress_message: is10sSeamless
        ? "Starting 10s Seamless Clip (5s Clip 1 -> Last Frame -> 5s Clip 2)..."
        : "Submitting async ZeroGPU animation job...",
    });
    try {
      const payload = {
        image_data: srcImage,
        motion_prompt: motionPrompt.trim() || "gentle devotional lighting motion",
        camera_motion: cameraMotion,
        video_engine: videoEngine,
        duration_seconds: is10sSeamless ? 5 : Number(animDuration),
        fps: Number(animFps),
        motion_strength: Number(motionStrength),
        seed: Number(animSeed) || 42,
      };
      const runner = is10sSeamless ? submitAndPollSeamless10sAnimationJob : submitAndPollAnimationJob;
      const result = await runner(
        `${API}/api/studio/animate`,
        payload,
        API,
        jobUpdate => setAnimStatus(jobUpdate),
      );
      const videoUrl = result.videoBlobUrl || result.videoDataUrl || (result.video_data ? `data:${result.mime_type || "video/mp4"};base64,${result.video_data}` : "");
      setAnimResult(prev => {
        if (prev?.videoBlobUrl && prev.videoBlobUrl.startsWith("blob:")) {
          try { URL.revokeObjectURL(prev.videoBlobUrl); } catch {}
        }
        return { ...result, videoUrl };
      });
    } catch (err) {
      setAnimStatus(null);
      setAnimError(formatApiError(err?.message || err, "AI animation failed."));
    } finally {
      setAnimBusy(false);
    }
  }

  async function downloadAnimMp4() {
    if (!animResult?.videoUrl) return;
    const ext = (animResult.mime_type || "").toLowerCase().includes("webm") ? "webm" : "mp4";
    const fileName = buildDescriptiveFileName({
      prefix: "SanatanMotion",
      title: motionPrompt.slice(0, 48),
      fallback: cameraMotion || "Clip",
      ext,
    });
    if (animResult.videoDataUrl || (animResult.videoUrl && animResult.videoUrl.startsWith("data:"))) {
      await exportMediaFile({
        dataUrl: animResult.videoDataUrl || animResult.videoUrl,
        fileName,
        title: "Sanatan AI Animated Clip",
      });
      return;
    }
    const resp = await fetch(animResult.videoUrl);
    const blob = await resp.blob();
    await exportMediaFile({ blob, fileName, title: "Sanatan AI Animated Clip" });
  }

  async function handleUpscaleVideoUpload(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUpscaleVideoError("");
    setUpscaleVideoResult(prev => {
      if (prev?.videoUrl?.startsWith("blob:")) {
        try { URL.revokeObjectURL(prev.videoUrl); } catch {}
      }
      return null;
    });
    const objectUrl = URL.createObjectURL(file);
    let meta = { width: 0, height: 0, duration: 0 };
    try {
      meta = await probeVideoMetadata(file);
    } catch {
      // Keep default metadata if browser defers decode
    }
    setUpscaleVideoSource(prev => {
      if (prev?.url?.startsWith("blob:")) {
        try { URL.revokeObjectURL(prev.url); } catch {}
      }
      return {
        url: objectUrl,
        blob: file,
        name: file.name || "uploaded-video.mp4",
        sizeBytes: file.size || 0,
        width: meta.width || 0,
        height: meta.height || 0,
        duration: meta.duration || 0,
      };
    });
  }

  async function useGeneratedAnimForUpscale() {
    if (!animResult?.videoUrl) return;
    setUpscaleVideoError("");
    let meta = { width: 0, height: 0, duration: Number(animResult.duration_seconds) || 0 };
    try {
      meta = await probeVideoMetadata(animResult.videoUrl);
    } catch {
      // keep fallback metadata
    }
    setUpscaleVideoSource(prev => {
      if (prev?.blob && prev?.url?.startsWith("blob:")) {
        try { URL.revokeObjectURL(prev.url); } catch {}
      }
      return {
        url: animResult.videoUrl,
        blob: null,
        name: `${animResult.model || "SanatanMotion"}_${animResult.duration_seconds || 5}s.mp4`,
        sizeBytes: 0,
        width: meta.width || 0,
        height: meta.height || 0,
        duration: meta.duration || Number(animResult.duration_seconds) || 0,
      };
    });
  }

  async function handleRunVideo4kUpscale(overrideSource = null) {
    if (upscaleVideoBusy) return;
    const activeSrc = overrideSource || upscaleVideoSource || (
      animResult?.videoUrl
        ? {
            url: animResult.videoUrl,
            blob: null,
            name: `${animResult.model || "SanatanMotion"}_${animResult.duration_seconds || 5}s.mp4`,
            width: 0,
            height: 0,
            duration: Number(animResult.duration_seconds) || 5,
          }
        : null
    );
    if (!activeSrc?.url && !activeSrc?.blob) {
      setUpscaleVideoError("Please generate an animation clip or upload a video to upscale to 4K.");
      return;
    }

    setUpscaleVideoBusy(true);
    setUpscaleVideoError("");
    setUpscaleVideoProgress(4);
    setUpscaleVideoStatus("Preparing 4K upscale pipeline…");
    setUpscaleVideoResult(prev => {
      if (prev?.videoUrl?.startsWith("blob:")) {
        try { URL.revokeObjectURL(prev.videoUrl); } catch {}
      }
      return null;
    });

    try {
      const result = await upscaleVideoTo4k({
        videoUrl: activeSrc.url || "",
        videoBlob: activeSrc.blob || null,
        aspectRatio: upscaleVideoAspect,
        detailBoost: upscaleVideoBoost,
        apiBaseUrl: API,
        onStatus: st => {
          if (typeof st?.progress === "number") setUpscaleVideoProgress(st.progress);
          if (st?.progress_message) setUpscaleVideoStatus(st.progress_message);
        },
      });
      setUpscaleVideoProgress(100);
      setUpscaleVideoStatus(`Ready · ${result.width}×${result.height} (4K UHD)`);
      setUpscaleVideoResult({
        ...result,
        sourceName: activeSrc.name || "SanatanClip.mp4",
      });
    } catch (err) {
      setUpscaleVideoError(formatApiError(err?.message || err, "4K video upscale failed."));
      setUpscaleVideoStatus("");
      setUpscaleVideoProgress(0);
    } finally {
      setUpscaleVideoBusy(false);
    }
  }

  async function downloadUpscaled4kMp4() {
    if ((!upscaleVideoResult?.videoBlob && !upscaleVideoResult?.videoUrl) || upscaleExportBusy) return;
    const fileName = buildDescriptiveFileName({
      prefix: "Sanatan4K",
      title: (upscaleVideoResult.sourceName || motionPrompt || "Video").replace(/\.[^/.]+$/, "").slice(0, 48),
      fallback: `${upscaleVideoResult.width || 2160}x${upscaleVideoResult.height || 3840}`,
      ext: "mp4",
    });
    setUpscaleExportBusy(true);
    setUpscaleExportError("");
    setUpscaleExportToast("");
    setUpscaleExportStatus("Preparing 4K download…");
    try {
      let blob = upscaleVideoResult.videoBlob || null;
      if (!blob && upscaleVideoResult.videoUrl) {
        const resp = await fetch(upscaleVideoResult.videoUrl);
        if (!resp.ok) throw new Error(`Could not read rendered 4K video (HTTP ${resp.status}).`);
        blob = await resp.blob();
      }
      if (!blob || blob.size <= 0) throw new Error("Rendered 4K video buffer is empty.");
      const res = await exportMediaFile({
        blob,
        fileName,
        title: `Sanatan 4K Ultra HD (${upscaleVideoResult.width}×${upscaleVideoResult.height})`,
        apiBase: API,
        onProgress: msg => setUpscaleExportStatus(msg),
        allowNewTabFallback: true,
      });
      if (res?.method === "aborted") {
        setUpscaleExportStatus("");
      } else if (res?.warning) {
        setUpscaleExportToast(res.warning);
      } else {
        setUpscaleExportToast(`Download started: ${fileName} (${(blob.size / (1024 * 1024)).toFixed(1)} MB)`);
      }
    } catch (err) {
      setUpscaleExportError(formatApiError(err?.message || err, "4K download failed. Try Open Video or Save to Drive."));
    } finally {
      setUpscaleExportBusy(false);
      setUpscaleExportStatus("");
    }
  }

  async function saveUpscaled4kToDrive() {
    if ((!upscaleVideoResult?.videoBlob && !upscaleVideoResult?.videoUrl) || upscaleExportBusy) return;
    const fileName = buildDescriptiveFileName({
      prefix: "Sanatan4K",
      title: (upscaleVideoResult.sourceName || motionPrompt || "Video").replace(/\.[^/.]+$/, "").slice(0, 48),
      fallback: `${upscaleVideoResult.width || 2160}x${upscaleVideoResult.height || 3840}`,
      ext: "mp4",
    });
    setUpscaleExportBusy(true);
    setUpscaleExportError("");
    setUpscaleExportToast("");
    setUpscaleExportStatus("Uploading 4K MP4 to Google Drive…");
    try {
      let blob = upscaleVideoResult.videoBlob || null;
      if (!blob && upscaleVideoResult.videoUrl) {
        const resp = await fetch(upscaleVideoResult.videoUrl);
        if (!resp.ok) throw new Error(`Could not read rendered 4K video (HTTP ${resp.status}).`);
        blob = await resp.blob();
      }
      const asset = await saveBlobToGoogleDrive({
        blob,
        fileName,
        apiBase: API,
        sourceStudio: "visuals",
        assetType: "video",
        onProgress: msg => setUpscaleExportStatus(msg),
      });
      setUpscaleExportToast(
        asset?.web_view_link
          ? `Saved to Google Drive: ${fileName}`
          : `Saved to Google Drive (${(blob.size / (1024 * 1024)).toFixed(1)} MB)`,
      );
    } catch (err) {
      setUpscaleExportError(formatApiError(err?.message || err, "Google Drive upload failed."));
    } finally {
      setUpscaleExportBusy(false);
      setUpscaleExportStatus("");
    }
  }

  function clearUpscaled4kResult() {
    setUpscaleVideoResult(prev => {
      if (prev?.videoUrl?.startsWith("blob:")) {
        try { URL.revokeObjectURL(prev.videoUrl); } catch {}
      }
      return null;
    });
    setUpscaleVideoError("");
    setUpscaleVideoStatus("");
    setUpscaleVideoProgress(0);
    setUpscaleExportError("");
    setUpscaleExportToast("");
    setUpscaleExportStatus("");
  }

  async function removeGalleryItem(id) {
    await deleteGalleryItem(id);
    setGallery(curr => curr.filter(item => item.id !== id));
    if (activeImage?.id === id) setActiveImage(null);
  }

  const effectiveAnimPreview = animSourceUrl || activeImage?.dataUrl || "";
  const engineChoices = (() => {
    const byId = new Map(IMAGE_MODEL_CHOICES.map(mc => [mc.id, mc]));
    for (const remoteChoice of mediaStatus?.image_model_choices || []) {
      if (remoteChoice?.id && !byId.has(remoteChoice.id)) {
        byId.set(remoteChoice.id, remoteChoice);
      }
    }
    return Array.from(byId.values());
  })();

  return (
    <section className="content visual-studio-page">
      <div className="form-panel" style={{ marginBottom: 22 }}>
        <div className="voice-section-title">
          <Sparkles size={18} />
          <strong>GENERATE WITH GPT — ChatGPT Web Workspace</strong>
        </div>
        <p className="muted-copy">ChatGPT को इस workspace में खोलने का प्रयास करें। अगर browser सुरक्षा के कारण embedded login उपलब्ध न हो, तो Open ChatGPT दबाकर उसी account में login करें।</p>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", margin: "12px 0" }}>
          <button className="primary-btn" type="button" onClick={() => window.open("https://chatgpt.com/", "_blank", "noopener,noreferrer")}>Open ChatGPT <span aria-hidden="true">↗</span></button>
          <label className="secondary-btn" style={{ cursor: "pointer" }}>
            <Upload size={14} /> IMPORT FROM CHATGPT
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={handleChatGPTImport} style={{ display: "none" }} />
          </label>
        </div>
        <div style={{ border: "1px solid rgba(214,168,75,.28)", borderRadius: 12, padding: 22, background: "linear-gradient(145deg, #17130d, #101114)", textAlign: "center" }}>
          <div style={{ fontSize: 34, marginBottom: 10 }}>✦</div>
          <strong style={{ display: "block", fontSize: 18, marginBottom: 8 }}>Your dedicated ChatGPT workspace</strong>
          <p className="muted-copy" style={{ maxWidth: 620, margin: "0 auto 16px" }}>Secure ChatGPT sign-in opens in its own browser tab. After creating an image, return here and import it directly into your Studio Gallery.</p>
          <button className="primary-btn" type="button" onClick={() => window.open("https://chatgpt.com/", "_blank", "noopener,noreferrer")}>Continue to ChatGPT <span aria-hidden="true">↗</span></button>
        </div>
        <p className="muted-copy" style={{ marginTop: 10 }}>ChatGPT sign-in cannot be embedded inside this web app because ChatGPT blocks third-party frames. This dedicated panel keeps the ChatGPT workflow and image import together in Studio.</p>
      </div>
      <div className="page-heading">
        <div className="eyebrow"><span /> STANDALONE VISUAL &amp; MOTION ENGINE</div>
        <h1>Visual &amp; <em>Animation Studio.</em></h1>
        <p>
          Create 4K devotional imagery across six sacred styles with NVIDIA FLUX.1-dev and Google Imagen 3 / Gemini Image
          primary precision, Cloudflare FLUX.2-dev &amp; Pollinations resilience, upscale fine details, and animate scenes at 24 FPS.
        </p>
      </div>

      <CanvaProBar
        apiBase={API}
        canvaStatus={canvaStatus}
        canvaBusy={canvaBusy}
        canvaError={canvaError}
        lastEditUrl={canvaLastEditUrl}
        onDisconnect={disconnectCanva}
        onRefreshStatus={loadCanvaStatus}
        onOpenImport={() => setCanvaImportOpen(true)}
      />

      {hfTokenStatus?.configured && (
        <div className="notice" style={{display:"grid",gap:8,marginBottom:12}}>
          <strong>Hugging Face account rotation · {hfTokenStatus.token_count} accounts</strong>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:7}}>
            {(hfTokenStatus.tokens || []).map(token => (
              <div key={token.index} style={{padding:"8px 10px",border:"1px solid var(--border, #444)",borderRadius:10}}>
                <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
                  <strong>HF {token.index}</strong>
                  <small>{token.status === "invalid" ? "Invalid (401)" : token.status === "resting" || token.status === "cooldown" || token.status === "quota_limited" ? "Resting (24h ZeroGPU)" : token.status === "active" ? "Last success" : "Ready"}{token.source ? ` · ${token.source}` : ""}</small>
                </div>
                <small>{token.masked}</small>
                <small style={{display:"block",opacity:.82}}>
                  Today: {token.requests_today ?? 0} · Total: {token.total_requests ?? token.uses ?? 0}
                </small>
                {token.cooldown_remaining_seconds > 0 && (
                  <small>
                    {" "}· Resting {token.cooldown_remaining_seconds >= 3600
                      ? `${Math.ceil(token.cooldown_remaining_seconds / 3600)}h`
                      : `${Math.ceil(token.cooldown_remaining_seconds / 60)}m`}
                  </small>
                )}
                {token.last_error && <small style={{display:"block",opacity:.75,marginTop:3}}>{token.last_error.slice(0,110)}</small>}
              </div>
            ))}
          </div>
          <small>Account status is based on recent generation attempts (same tracker as Songs Studio); it is not a live GPU-seconds balance.</small>
        </div>
      )}
      {mediaStatus && (
        <div className="voice-status-row">
          <div>
            <Sparkles size={18} />
            <div>
              <strong>
                {mediaStatus.qwen_image_configured
                  ? `Qwen-Image · Hugging Face ZeroGPU (${mediaStatus.hf_tokens_count || hfTokenStatus?.token_count || 0}x Tokens) Primary`
                  : mediaStatus.gemini_image_configured
                    ? "Google Gemini Image Primary"
                    : mediaStatus.cloudflare_configured
                      ? "Cloudflare · FLUX.1-schnell / FLUX.2-dev Primary"
                      : "Pollinations AI · GPTImage / FLUX Primary"}
                {mediaStatus.reference_image_generation_configured ? " · Reference Resemblance ON" : ""}
              </strong>
              <span>
                Chain: Qwen-Image (Qwen-Image -&gt; 2512 -&gt; Fast) -&gt; FLUX.1-dev -&gt; Gemini Image -&gt; Cloudflare Backup · Animation: {mediaStatus.ai_video_model || "LTX-2.5 / LTX-2.3"}
              </span>
            </div>
          </div>
          <span className="voice-free-label">HIGH-PRECISION STUDIO</span>
        </div>
      )}

      <div className="visual-studio-grid">
        {/* LEFT COLUMN: IMAGE GENERATION FORM */}
        <form className="form-panel visual-form-panel" onSubmit={handleGenerateImage}>
          <div className="voice-section-title">
            <Image size={18} />
            <strong>1. Devotional Image Generator</strong>
          </div>

          <label className="field-label">VISUAL STYLE PRESET</label>
          <div className="style-preset-grid">
            {IMAGE_STYLE_PRESETS.map(preset => (
              <button
                type="button"
                key={preset.id}
                className={`style-preset-card ${stylePreset === preset.id ? "selected" : ""}`}
                onClick={() => setStylePreset(preset.id)}
              >
                <strong>{preset.label}</strong>
                <small>{preset.desc}</small>
              </button>
            ))}
          </div>

          <label className="field-label">AI IMAGE MODEL (2026 FLAGSHIP POOL)</label>
          <select
            className="text-input"
            value={modelChoice}
            onChange={e => setModelChoice(e.target.value)}
          >
            {engineChoices.map(mc => (
              <option key={mc.id} value={mc.id}>{mc.label}</option>
            ))}
          </select>

          <label className="field-label">ASPECT RATIO</label>
          <div className="ratio-pill-row">
            {IMAGE_ASPECT_RATIOS.map(ratio => (
              <button
                type="button"
                key={ratio}
                className={`song-preset-btn secondary-btn ${aspectRatio === ratio ? "active" : ""}`}
                onClick={() => setAspectRatio(ratio)}
              >
                {ratio}
              </button>
            ))}
          </div>

          <label className="field-label" htmlFor="vs-test-prompts">TEMP TEST PROMPTS <span>REMOVE AFTER IMAGE QUALITY TESTING</span></label>
          <select
            id="vs-test-prompts"
            className="text-input"
            value={testPromptChoice}
            onChange={e => applyTestPrompt(e.target.value)}
          >
            <option value="">Choose a ready-made test prompt…</option>
            {TEMP_TEST_PROMPTS.map(item => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </select>

          <div className="song-label-row">
            <label htmlFor="vs-prompt">SCENE / ARTWORK PROMPT (HINDI OR ENGLISH)</label>
            <div className="song-label-actions">
              <button
                type="button"
                className="song-template-btn"
                onClick={handleEnhancePrompt}
                disabled={enhanceBusy || !prompt.trim()}
              >
                {enhanceBusy ? <LoaderCircle className="spin" size={13} /> : <WandSparkles size={13} />}
                {enhanceBusy ? "Enhancing..." : "Enhance Prompt with AI"}
              </button>
              <button
                type="button"
                className="song-clear-btn"
                disabled={!prompt.trim()}
                onClick={() => {
                  setUndoClear({ field: "prompt", value: prompt });
                  setPrompt("");
                }}
              >
                <X size={12} /> Clear
              </button>
              <button
                type="button"
                className="song-clear-btn"
                onClick={resetImageWorkspace}
                title="Reset prompt & image generation controls"
              >
                <RotateCcw size={12} /> Reset
              </button>
            </div>
          </div>
          {undoClear?.field === "prompt" && (
            <div className="undo-toast" role="status">
              <span>Artwork prompt cleared.</span>
              <button type="button" className="text-copy-btn" onClick={() => { setPrompt(undoClear.value); setUndoClear(null); }}>
                Undo
              </button>
            </div>
          )}
          <textarea
            id="vs-prompt"
            className="text-input voice-textarea vs-prompt-textarea"
            value={prompt}
            onChange={e => { setPrompt(e.target.value); if (undoClear?.field === "prompt") setUndoClear(null); }}
            placeholder="Describe your scene in Hindi or English (e.g. राम दरबार में सोने के दीपक)..."
          />
          {enhanceInfo && (
            <div className="song-field-hint vs-enhance-note">
              <strong>{enhanceInfo.provider}:</strong> {enhanceInfo.camera_hint} · {enhanceInfo.lighting_notes}
            </div>
          )}

          <div className="song-label-row" style={{ marginBottom: "6px" }}>
            <label className="field-label" htmlFor="vs-negative" style={{ margin: 0 }}>NEGATIVE PROMPT <span>OPTIONAL</span></label>
            <button
              type="button"
              className="song-clear-btn"
              disabled={!negativePrompt.trim()}
              onClick={() => {
                setUndoClear({ field: "negative", value: negativePrompt });
                setNegativePrompt("");
              }}
            >
              <X size={12} /> Clear
            </button>
          </div>
          {undoClear?.field === "negative" && (
            <div className="undo-toast" role="status">
              <span>Negative prompt cleared.</span>
              <button type="button" className="text-copy-btn" onClick={() => { setNegativePrompt(undoClear.value); setUndoClear(null); }}>
                Undo
              </button>
            </div>
          )}
          <input
            id="vs-negative"
            className="text-input"
            value={negativePrompt}
            onChange={e => { setNegativePrompt(e.target.value); if (undoClear?.field === "negative") setUndoClear(null); }}
            placeholder="e.g. cartoon, blurry, extra limbs, text, watermark"
          />

          <div className="voice-controls vs-sliders">
            <label>
              Guidance Scale <b>{Number(guidance).toFixed(1)}</b>
              <input
                type="range"
                min="1"
                max="15"
                step="0.5"
                value={guidance}
                onChange={e => setGuidance(Number(e.target.value))}
              />
            </label>
            <label>
              Reference Weight <b>{Number(referenceWeight).toFixed(2)}</b>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={referenceWeight}
                onChange={e => setReferenceWeight(Number(e.target.value))}
              />
            </label>
          </div>

          <div className="vs-seed-row">
            <label className="consent-line vs-seed-check">
              <input
                type="checkbox"
                checked={useRandomSeed}
                onChange={e => setUseRandomSeed(e.target.checked)}
              />
              Random seed each generation
            </label>
            {!useRandomSeed && (
              <input
                type="number"
                className="text-input vs-seed-input"
                value={seed}
                onChange={e => setSeed(Number(e.target.value))}
                min="0"
                max="2147483647"
              />
            )}
          </div>

          <label className="field-label">FACE / DEITY IDENTITY LOCK REFERENCES <span>UP TO 4</span></label>
          <label className="file-drop vs-file-drop">
            <Upload size={16} />
            <span>Upload face or deity reference images ({referenceImages.length}/4 loaded)</span>
            <input type="file" accept="image/*" multiple onChange={handleReferenceUpload} />
          </label>
          {referenceImages.length > 0 && (
            <div className="vs-ref-grid">
              {referenceImages.map((ref, idx) => (
                <div className="vs-ref-card" key={ref.id}>
                  <img src={ref.dataUrl} alt={ref.label} />
                  <input
                    value={ref.label}
                    onChange={e =>
                      setReferenceImages(curr =>
                        curr.map((it, i) => (i === idx ? { ...it, label: e.target.value } : it))
                      )
                    }
                    placeholder="Deity / Character name"
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setReferenceImages(curr => curr.filter((_, i) => i !== idx))}
                    aria-label="Remove reference image"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <button className="primary-btn voice-generate" type="submit" disabled={imageBusy || !prompt.trim()}>
            {imageBusy ? <LoaderCircle className="spin" size={17} /> : <Sparkles size={17} />}
            {imageBusy ? "Generating Artwork..." : "Generate Sacred Artwork"}
          </button>
          {imageError && <div className="notice"><AlertCircle size={16} />{imageError}</div>}
        </form>

        {/* RIGHT COLUMN: ACTIVE PREVIEW + UPSCALER */}
        <div className="preview-card visual-preview-panel">
          <div className="voice-section-title">
            <ZoomIn size={18} />
            <strong>Result Preview &amp; 4K Upscaler</strong>
          </div>
          {activeImage ? (
            <>
              <img
                className="scene-image-preview vs-main-preview"
                src={activeImage.dataUrl}
                alt="Generated artwork"
                style={{ width: "100%", height: "auto", maxHeight: "none", objectFit: "contain" }}
              />
              <div className="vs-result-meta">
                <strong>{activeImage.provider} · {activeImage.model}</strong>
                <span>
                  {activeImage.imageSize} · Seed {activeImage.seed} · Generated by {activeImage.model}
                </span>
                {activeImage.fallbackUsed && activeImage.primaryError && (
                  <details className="vs-backup-badge" style={{ marginTop: "6px" }}>
                    <summary
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        cursor: "pointer",
                        fontSize: "12px",
                        padding: "3px 10px",
                        borderRadius: "999px",
                        background: "rgba(255, 196, 86, 0.14)",
                        border: "1px solid rgba(255, 196, 86, 0.32)",
                        color: "#ffd98a",
                        userSelect: "none",
                      }}
                    >
                      Backup Engine Used ({activeImage.provider})
                    </summary>
                    <small className="song-field-hint" style={{ display: "block", marginTop: "6px", opacity: 0.85, wordBreak: "break-word" }}>
                      {activeImage.primaryError}
                    </small>
                  </details>
                )}
              </div>
              <div className="voiceover-tools vs-action-row">
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => handleUpscale(2)}
                  disabled={upscaleBusy}
                >
                  {upscaleBusy ? <LoaderCircle className="spin" size={14} /> : <ZoomIn size={14} />}
                  Upscale 2x
                </button>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => handleUpscale(4)}
                  disabled={upscaleBusy}
                >
                  {upscaleBusy ? <LoaderCircle className="spin" size={14} /> : <ZoomIn size={14} />}
                  Upscale 4x (4K)
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => sendToAnimation(activeImage.dataUrl)}
                >
                  <Film size={14} />
                  Animate This Image
                </button>
                <button type="button" className="secondary-btn" onClick={downloadActiveImage}>
                  <Download size={14} />
                  Download PNG
                </button>
                <label className="vs-inline-select" style={{ marginLeft: 4 }}>
                  <select value={canvaPreset} onChange={e => setCanvaPreset(e.target.value)} aria-label="Canva design size preset">
                    {CANVA_DESIGN_PRESETS.map(cp => <option key={cp.id} value={cp.id}>{cp.label}</option>)}
                  </select>
                </label>
                <button
                  type="button"
                  className="secondary-btn canva-inline-btn"
                  onClick={() => openInCanvaPro({
                    imageData: activeImage.dataUrl,
                    title: `Sanatan Artwork · ${activeImage.stylePreset || "Visual"}`,
                  })}
                  disabled={canvaBusy}
                >
                  {canvaBusy ? <LoaderCircle className="spin" size={14} /> : <Palette size={14} />}
                  {canvaBusy ? "Opening Canva…" : "Edit in Canva Pro"}
                </button>
              </div>
            </>
          ) : (
            <div className="empty-state vs-empty-preview">
              <Image size={32} />
              <h3>No artwork generated yet</h3>
              <p>Choose a style preset and click Generate Sacred Artwork to preview and upscale in 4K.</p>
            </div>
          )}
        </div>
      </div>

      {/* PERSISTENT GALLERY STRIP */}
      {gallery.length > 0 && (
        <div className="plan-block vs-gallery-block">
          <label>PERSISTENT VISUAL GALLERY ({gallery.length}) — CLICK TO PREVIEW OR ANIMATE</label>
          <div className="vs-gallery-strip">
            {gallery.map(item => (
              <div className={`vs-gallery-item ${activeImage?.id === item.id ? "selected" : ""}`} key={item.id}>
                <button
                  type="button"
                  className="vs-gallery-thumb-btn"
                  onClick={() => {
                    setActiveImage(item);
                    setAnimSourceUrl(item.dataUrl);
                  }}
                >
                  <img src={item.dataUrl} alt={item.stylePreset || "Gallery artwork"} />
                </button>
                <div className="vs-gallery-foot">
                  <span>{item.imageSize || item.aspectRatio}</span>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => removeGalleryItem(item.id)}
                    aria-label="Delete gallery item"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* PRO AI SCENE ANIMATION PANEL */}
      <form className="form-panel vs-animation-panel" ref={animSectionRef} onSubmit={handleAnimate}>
        <div className="voice-section-title">
          <Film size={18} />
          <strong>2. Pro AI Scene Animation Engine (Async ZeroGPU Queue)</strong>
        </div>

        <div className="vs-anim-grid">
          <div className="vs-anim-source-col">
            <label className="field-label">SOURCE IMAGE FOR ANIMATION</label>
            {effectiveAnimPreview ? (
              <img className="scene-image-preview vs-anim-preview" src={effectiveAnimPreview} alt="Animation input" />
            ) : (
              <div className="empty-state vs-empty-preview">
                <Film size={28} />
                <h3>Select or upload an image</h3>
                <p>Generate artwork above or upload a frame below to animate.</p>
              </div>
            )}
            <label className="file-drop vs-file-drop">
              <Upload size={15} />
              <span>Upload custom image for animation</span>
              <input type="file" accept="image/*" onChange={handleAnimSourceUpload} />
            </label>
          </div>

          <div className="vs-anim-controls-col">
            <label className="field-label">VIDEO ENGINE (KLING-CLASS MOTION)</label>
            <div className="ratio-pill-row">
              {VIDEO_ENGINE_CHOICES.map(ve => (
                <button
                  type="button"
                  key={ve.id}
                  className={`song-preset-btn secondary-btn ${videoEngine === ve.id ? "active" : ""}`}
                  onClick={() => setVideoEngine(ve.id)}
                >
                  {ve.label}
                </button>
              ))}
            </div>

            <label className="field-label">CAMERA MOTION PRESET</label>
            <div className="ratio-pill-row">
              {CAMERA_MOTION_OPTIONS.map(opt => (
                <button
                  type="button"
                  key={opt.id}
                  className={`song-preset-btn secondary-btn ${cameraMotion === opt.id ? "active" : ""}`}
                  onClick={() => setCameraMotion(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="song-label-row" style={{ marginBottom: "6px" }}>
              <label className="field-label" htmlFor="vs-motion-prompt" style={{ margin: 0 }}>EDITABLE MOTION PROMPT</label>
              <div className="song-label-actions">
                <button
                  type="button"
                  className="song-clear-btn"
                  disabled={!motionPrompt.trim()}
                  onClick={() => {
                    setUndoClear({ field: "motion", value: motionPrompt });
                    setMotionPrompt("");
                  }}
                >
                  <X size={12} /> Clear
                </button>
                <button
                  type="button"
                  className="song-clear-btn"
                  onClick={resetAnimationWorkspace}
                  title="Reset motion prompt, camera preset & sliders"
                >
                  <RotateCcw size={12} /> Reset
                </button>
              </div>
            </div>
            {undoClear?.field === "motion" && (
              <div className="undo-toast" role="status">
                <span>Motion prompt cleared.</span>
                <button type="button" className="text-copy-btn" onClick={() => { setMotionPrompt(undoClear.value); setUndoClear(null); }}>
                  Undo
                </button>
              </div>
            )}
            <textarea
              id="vs-motion-prompt"
              className="text-input voice-textarea vs-motion-textarea"
              value={motionPrompt}
              onChange={e => { setMotionPrompt(e.target.value); if (undoClear?.field === "motion") setUndoClear(null); }}
            />

            <label className="field-label">CLIP DURATION MODE</label>
            <div className="ratio-pill-row" style={{ marginBottom: 10 }}>
              <button
                type="button"
                className={`song-preset-btn secondary-btn ${animDurationMode === "5s" ? "active" : ""}`}
                onClick={() => setAnimDurationMode("5s")}
              >
                5s Standard Clip
              </button>
              <button
                type="button"
                className={`song-preset-btn secondary-btn ${animDurationMode === "10s" ? "active" : ""}`}
                onClick={() => setAnimDurationMode("10s")}
              >
                10s (Seamless 5s + 5s)
              </button>
            </div>
            {animDurationMode === "10s" && (
              <p className="song-field-hint" style={{ marginTop: 0, marginBottom: 10 }}>
                Chained 2-pass pipeline: Clip 1 (5s) → Exact Final Frame Capture → Clip 2 (5s) → Zero-gap seamless stitch.
              </p>
            )}

            <div className="voice-controls">
              {animDurationMode === "5s" ? (
                <label>
                  Duration <b>{Number(animDuration).toFixed(1)}s</b>
                  <input
                    type="range"
                    min="2.0"
                    max="6.0"
                    step="0.5"
                    value={animDuration}
                    onChange={e => setAnimDuration(Number(e.target.value))}
                  />
                </label>
              ) : (
                <label>
                  Duration <b>10.0s (2 × 5.0s Seamless)</b>
                </label>
              )}
              <label>
                Motion Strength <b>{Number(motionStrength).toFixed(2)}</b>
                <input
                  type="range"
                  min="0.1"
                  max="1.0"
                  step="0.05"
                  value={motionStrength}
                  onChange={e => setMotionStrength(Number(e.target.value))}
                />
              </label>
            </div>

            <div className="vs-fps-seed-row">
              <div>
                <label className="field-label">FRAME RATE (FPS)</label>
                <div className="ratio-pill-row">
                  <button
                    type="button"
                    className={`song-preset-btn secondary-btn ${animFps === 16 ? "active" : ""}`}
                    onClick={() => setAnimFps(16)}
                  >
                    16 FPS (Fast Native)
                  </button>
                  <button
                    type="button"
                    className={`song-preset-btn secondary-btn ${animFps === 24 ? "active" : ""}`}
                    onClick={() => setAnimFps(24)}
                  >
                    24 FPS (Optical-Flow Smooth)
                  </button>
                </div>
              </div>
              <div>
                <label className="field-label" htmlFor="vs-anim-seed">SEED</label>
                <input
                  id="vs-anim-seed"
                  type="number"
                  className="text-input vs-seed-input"
                  value={animSeed}
                  onChange={e => setAnimSeed(Number(e.target.value))}
                  min="0"
                  max="2147483647"
                />
              </div>
            </div>

            <button
              className="primary-btn voice-generate"
              type="submit"
              disabled={animBusy || !effectiveAnimPreview}
            >
              {animBusy ? <LoaderCircle className="spin" size={17} /> : <Film size={17} />}
              {animBusy ? "Rendering AI Motion Clip..." : "Generate AI Animation (Async Queue)"}
            </button>

            {animStatus && (
              <div className="notice vs-job-status">
                {animBusy ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}
                <div>
                  <strong>Status: {String(animStatus.status || "queued").toUpperCase()}</strong>
                  <span>{animStatus.progress_message}</span>
                  {animStatus.space_id && <small>Space: {animStatus.space_id}</small>}
                </div>
              </div>
            )}

            {animError && <div className="notice"><AlertCircle size={16} />{animError}</div>}

            {animResult?.videoUrl && (
              <div className="scene-ai-video">
                <video controls controlsList="nodownload" playsInline loop preload="metadata" src={animResult.videoUrl} />
                <div className="scene-card-top">
                  <span>{animResult.model || "LTX-2.5"} · {animResult.fps} FPS · {animResult.duration_seconds}s</span>
                  <div className="song-label-actions">
                    <button
                      type="button"
                      className="text-copy-btn vs-4k-inline-btn"
                      onClick={async () => {
                        await useGeneratedAnimForUpscale();
                        await handleRunVideo4kUpscale({
                          url: animResult.videoUrl,
                          blob: null,
                          name: `${animResult.model || "SanatanMotion"}_${animResult.duration_seconds || 5}s.mp4`,
                        });
                      }}
                      disabled={upscaleVideoBusy}
                    >
                      {upscaleVideoBusy ? <LoaderCircle className="spin" size={13} /> : <ZoomIn size={13} />}
                      {upscaleVideoBusy ? "Upscaling 4K…" : "4K Upscale"}
                    </button>
                    <button
                      type="button"
                      className="text-copy-btn canva-inline-btn"
                      onClick={() => openInCanvaPro({
                        videoUrl: animResult.videoUrl,
                        title: `Sanatan Motion Frame · ${animResult.model || "Clip"}`,
                      })}
                      disabled={canvaBusy}
                    >
                      {canvaBusy ? <LoaderCircle className="spin" size={13} /> : <Palette size={13} />}
                      Edit Frame in Canva Pro
                    </button>
                    <button type="button" className="text-copy-btn" onClick={downloadAnimMp4}>
                      <Download size={13} /> Download MP4
                    </button>
                  </div>
                </div>
                <small>{animResult.resolution_note}</small>
              </div>
            )}

            <div className="vs-upscale-card">
              <div className="vs-upscale-head">
                <div className="voice-section-title" style={{ marginBottom: 0 }}>
                  <ZoomIn size={16} />
                  <strong>4K Video Upscale Studio (9:16 &amp; 16:9)</strong>
                </div>
                {(() => {
                  const activeW = upscaleVideoSource?.width || 0;
                  const activeH = upscaleVideoSource?.height || 0;
                  const targetDims = resolve4kTargetDimensions(upscaleVideoAspect, activeW, activeH);
                  const srcBadge = activeW && activeH
                    ? `${activeW}×${activeH} (${Math.max(activeW, activeH) >= 2160 ? "4K" : Math.max(activeW, activeH) >= 1080 ? "HD" : "SD"})`
                    : (animResult?.videoUrl ? "Generated Clip" : "SD / HD");
                  return (
                    <span className={`vs-res-pill ${upscaleVideoResult ? "ready" : upscaleVideoBusy ? "loading" : ""}`}>
                      {upscaleVideoBusy
                        ? `Upscaling ${upscaleVideoProgress}%`
                        : upscaleVideoResult
                          ? `Ready · 4K ${upscaleVideoResult.width}×${upscaleVideoResult.height}`
                          : `${srcBadge} → 4K (${targetDims.width}×${targetDims.height})`}
                    </span>
                  );
                })()}
              </div>

              <div className="extract-upload-dropzone vs-upscale-dropzone">
                <input
                  type="file"
                  accept="video/*,.mp4,.webm,.mov,.mkv,.avi"
                  className="extract-upload-overlay-input"
                  onClick={e => { e.currentTarget.value = ""; }}
                  onChange={handleUpscaleVideoUpload}
                  aria-label="Upload video file to upscale to 4K"
                />
                <div className="extract-upload-visual">
                  <span className="secondary-btn extract-upload-pill">
                    <Upload size={14} />
                    Upload Video
                  </span>
                  <div className="extract-upload-meta">
                    <strong>{upscaleVideoSource?.name || "Upload MP4 / WebM / MOV clip (or use generated clip)"}</strong>
                    <span>
                      {upscaleVideoSource?.width
                        ? `${upscaleVideoSource.width}×${upscaleVideoSource.height}${upscaleVideoSource.duration ? ` · ${upscaleVideoSource.duration.toFixed(1)}s` : ""} · Tap to replace`
                        : "Supports both 9:16 Reels/Shorts (2160×3840) and 16:9 Cinema (3840×2160)"}
                    </span>
                  </div>
                </div>
              </div>

              {animResult?.videoUrl && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={useGeneratedAnimForUpscale}
                    disabled={upscaleVideoBusy}
                  >
                    <Film size={14} /> Use Generated Animated Clip
                  </button>
                </div>
              )}

              <div className="vs-grid-2">
                <div>
                  <label className="field-label">TARGET 4K ASPECT RATIO</label>
                  <select
                    className="text-input"
                    value={upscaleVideoAspect}
                    onChange={e => setUpscaleVideoAspect(e.target.value)}
                    disabled={upscaleVideoBusy}
                    aria-label="Target 4K video aspect ratio"
                  >
                    <option value="auto">Auto (Match Source Orientation)</option>
                    <option value="9:16">9:16 Vertical 4K (2160×3840)</option>
                    <option value="16:9">16:9 Landscape 4K (3840×2160)</option>
                    <option value="1:1">1:1 Square 4K (2160×2160)</option>
                  </select>
                </div>
                <label className="vs-boost-toggle">
                  <input
                    type="checkbox"
                    checked={upscaleVideoBoost}
                    onChange={e => setUpscaleVideoBoost(e.target.checked)}
                    disabled={upscaleVideoBusy}
                  />
                  <span>
                    <strong>Adaptive 4K Detail Boost</strong>
                    <small>Lanczos + subtle edge crispness</small>
                  </span>
                </label>
              </div>

              <button
                type="button"
                className="primary-btn full-width"
                onClick={() => handleRunVideo4kUpscale()}
                disabled={upscaleVideoBusy || (!upscaleVideoSource && !animResult?.videoUrl)}
              >
                {upscaleVideoBusy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />}
                {upscaleVideoBusy ? `Upscaling Video to 4K (${upscaleVideoProgress}%)…` : "Upscale Video to 4K Ultra HD"}
              </button>

              {(upscaleVideoBusy || upscaleVideoStatus) && (
                <div className="notice vs-job-status" role="status">
                  {upscaleVideoBusy ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}
                  <div style={{ width: "100%" }}>
                    <strong>{upscaleVideoBusy ? "PROCESSING 4K UPSCALE" : "4K STATUS"}</strong>
                    <span>{upscaleVideoStatus}</span>
                    {upscaleVideoBusy && (
                      <div className="vs-progress-track" aria-hidden="true">
                        <div className="vs-progress-fill" style={{ width: `${Math.max(4, Math.min(100, upscaleVideoProgress))}%` }} />
                      </div>
                    )}
                  </div>
                </div>
              )}

              {upscaleVideoError && (
                <div className="notice">
                  <AlertCircle size={16} />
                  {upscaleVideoError}
                </div>
              )}

              {upscaleVideoResult?.videoUrl && (
                <div className="scene-ai-video vs-4k-result">
                  <video controls playsInline loop preload="metadata" src={upscaleVideoResult.videoUrl} />
                  <div className="scene-card-top">
                    <span>
                      <strong>{upscaleVideoResult.resolutionLabel || "4K UHD"}</strong> · {upscaleVideoResult.width}×{upscaleVideoResult.height} ({upscaleVideoResult.aspectRatio})
                      {upscaleVideoResult.videoBlob?.size ? ` · ${(upscaleVideoResult.videoBlob.size / (1024 * 1024)).toFixed(1)} MB` : ""}
                      {upscaleVideoResult.provider ? ` · ${upscaleVideoResult.provider}` : ""}
                    </span>
                    <div className="song-label-actions">
                      <button type="button" className="text-copy-btn" onClick={downloadUpscaled4kMp4} disabled={upscaleExportBusy}>
                        {upscaleExportBusy ? <LoaderCircle className="spin" size={13} /> : <Download size={13} />}
                        {upscaleExportBusy ? "Exporting…" : "Download 4K MP4"}
                      </button>
                      <a
                        className="text-copy-btn"
                        href={upscaleVideoResult.videoUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open video in a new tab to play or save directly"
                      >
                        <ExternalLink size={13} /> Open
                      </a>
                      <button type="button" className="text-copy-btn" onClick={saveUpscaled4kToDrive} disabled={upscaleExportBusy} title="Back up 4K MP4 to connected Google Drive">
                        <CloudUpload size={13} /> Save to Drive
                      </button>
                      <button type="button" className="song-clear-btn" onClick={clearUpscaled4kResult} title="Clear 4K preview">
                        <X size={13} /> Clear
                      </button>
                    </div>
                  </div>
                  {upscaleExportStatus && (
                    <small style={{ display: "block", marginTop: "6px" }}>{upscaleExportStatus}</small>
                  )}
                  {upscaleExportToast && (
                    <div className="notice" style={{ marginTop: "6px", borderColor: "rgba(34,197,94,0.45)" }}>
                      <CheckCircle2 size={15} />
                      <span>{upscaleExportToast}</span>
                    </div>
                  )}
                  {upscaleExportError && (
                    <div className="notice" style={{ marginTop: "6px" }}>
                      <AlertCircle size={15} />
                      <span>{upscaleExportError}</span>
                    </div>
                  )}
                  {upscaleVideoResult.fallbackUsed && upscaleVideoResult.fallbackReason && (
                    <small>Cloud fallback notice: {upscaleVideoResult.fallbackReason}</small>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </form>

      <CanvaImportModal
        open={canvaImportOpen}
        onClose={() => setCanvaImportOpen(false)}
        apiBase={API}
        canvaConnected={Boolean(canvaStatus?.connected)}
        defaultTarget="gallery"
        targetOptions={[
          { id: "gallery", label: "Studio Gallery & Active Preview (PNG/JPG)" },
          { id: "anim-source", label: "Animation Source Frame (PNG/JPG)" },
          { id: "anim-result", label: "Animation Video Result Slot (MP4)" },
        ]}
        onImportAsset={handleImportFromCanva}
      />
    </section>
  );
}
