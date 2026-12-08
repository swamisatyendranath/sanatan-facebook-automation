import { useEffect, useRef, useState } from "react";
import {
  CAMERA_MOTION_OPTIONS,
  IMAGE_ASPECT_RATIOS,
  IMAGE_MODEL_CHOICES,
  IMAGE_STYLE_PRESETS,
  VIDEO_ENGINE_CHOICES,
  createRequestTimeoutSignal,
  exportMediaFile,
  formatApiError,
  mediaFileStamp,
  resizeImageDataUrl,
  studioFetch,
  submitAndPollAnimationJob,
  unicodeSafeSlug,
} from "./studioApi.js";
import {
  AlertCircle,
  Download,
  Film,
  Image,
  LoaderCircle,
  Sparkles,
  Trash2,
  Upload,
  WandSparkles,
  ZoomIn,
} from "lucide-react";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";
const GALLERY_DB = "sanatan-studio-visuals";
const GALLERY_STORE = "gallery";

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
  const [activeImage, setActiveImage] = useState(null);
  const [gallery, setGallery] = useState([]);

  // Animation panel state
  const [animSourceUrl, setAnimSourceUrl] = useState("");
  const [motionPrompt, setMotionPrompt] = useState(
    "Gentle breeze lifts sacred saffron robe while golden brass diya flames flicker softly"
  );
  const [videoEngine, setVideoEngine] = useState("auto_cinematic");
  const [cameraMotion, setCameraMotion] = useState("dolly_push_in");
  const [animDuration, setAnimDuration] = useState(3.5);
  const [animFps, setAnimFps] = useState(24);
  const [motionStrength, setMotionStrength] = useState(0.65);
  const [animSeed, setAnimSeed] = useState(42);
  const [animBusy, setAnimBusy] = useState(false);
  const [animStatus, setAnimStatus] = useState(null);
  const [animError, setAnimError] = useState("");
  const [animResult, setAnimResult] = useState(null);

  useEffect(() => {
    loadGalleryItems().then(items => {
      setGallery(items);
      if (items.length && !activeImage) {
        setActiveImage(items[0]);
      }
    });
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
    const requestSignal = createRequestTimeoutSignal(165_000);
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
      fileName: `${unicodeSafeSlug(activeImage.prompt?.slice(0, 48), "sanatan-art")}_${activeImage.stylePreset || "art"}_${activeImage.imageSize || "hd"}_${mediaFileStamp()}.png`,
      title: "Sanatan Sacred Artwork",
    });
  }

  async function handleAnimSourceUpload(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setAnimError("");
    try {
      const rawUrl = await readFileAsDataUrl(file);
      const prepped = file.size > 5_000_000 ? await resizeImageDataUrl(rawUrl, 1280, 0.92) : rawUrl;
      setAnimSourceUrl(prepped);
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
    setAnimStatus({ status: "queued", progress_message: "Submitting async ZeroGPU animation job..." });
    try {
      const result = await submitAndPollAnimationJob(
        `${API}/api/studio/animate`,
        {
          image_data: srcImage,
          motion_prompt: motionPrompt.trim() || "gentle devotional lighting motion",
          camera_motion: cameraMotion,
          video_engine: videoEngine,
          duration_seconds: Number(animDuration),
          fps: Number(animFps),
          motion_strength: Number(motionStrength),
          seed: Number(animSeed) || 42,
        },
        API,
        jobUpdate => setAnimStatus(jobUpdate)
      );
      const videoUrl = result.videoBlobUrl || result.videoDataUrl || (result.video_data ? `data:${result.mime_type || "video/mp4"};base64,${result.video_data}` : "");
      setAnimResult(prev => {
        if (prev?.videoBlobUrl && prev.videoBlobUrl.startsWith("blob:")) {
          try { URL.revokeObjectURL(prev.videoBlobUrl); } catch {}
        }
        return { ...result, videoUrl };
      });
    } catch (err) {
      setAnimError(formatApiError(err?.message || err, "AI animation failed."));
    } finally {
      setAnimBusy(false);
    }
  }

  async function downloadAnimMp4() {
    if (!animResult?.videoUrl) return;
    const fileName = `${unicodeSafeSlug(motionPrompt.slice(0, 48), "sanatan-ai-motion")}-${cameraMotion}_${animResult.fps || animFps}fps.mp4`;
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
      <div className="page-heading">
        <div className="eyebrow"><span /> STANDALONE VISUAL &amp; MOTION ENGINE</div>
        <h1>Visual &amp; <em>Animation Studio.</em></h1>
        <p>
          Create 4K devotional imagery across six sacred styles with NVIDIA FLUX.1-dev and Google Imagen 3 / Gemini Image
          primary precision, Cloudflare FLUX.2-dev &amp; Pollinations resilience, upscale fine details, and animate scenes at 24 FPS.
        </p>
      </div>

      {mediaStatus && (
        <div className="voice-status-row">
          <div>
            <Sparkles size={18} />
            <div>
              <strong>
                {mediaStatus.nvidia_configured
                  ? "NVIDIA NIM · FLUX.1-dev Primary"
                  : mediaStatus.gemini_image_configured
                    ? "Google Imagen 3 / Gemini Image Primary"
                    : mediaStatus.cloudflare_configured
                      ? "Cloudflare · FLUX.2-dev Primary"
                      : "Pollinations AI · GPTImage / FLUX Primary"}
                {mediaStatus.gemini_image_configured && mediaStatus.nvidia_configured ? " · Google Imagen 3 / Gemini Priority" : ""}
              </strong>
              <span>
                Chain: NVIDIA FLUX.1-dev (28 steps) -&gt; Google Imagen 3 / Gemini Image -&gt; Cloudflare -&gt; Pollinations · Animation: {mediaStatus.ai_video_model || "LTX-2.5 / Wan 2.2"}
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
            </div>
          </div>
          <textarea
            id="vs-prompt"
            className="text-input voice-textarea vs-prompt-textarea"
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            placeholder="Describe your scene in Hindi or English (e.g. राम दरबार में सोने के दीपक)..."
          />
          {enhanceInfo && (
            <div className="song-field-hint vs-enhance-note">
              <strong>{enhanceInfo.provider}:</strong> {enhanceInfo.camera_hint} · {enhanceInfo.lighting_notes}
            </div>
          )}

          <label className="field-label" htmlFor="vs-negative">NEGATIVE PROMPT <span>OPTIONAL</span></label>
          <input
            id="vs-negative"
            className="text-input"
            value={negativePrompt}
            onChange={e => setNegativePrompt(e.target.value)}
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
              <img className="scene-image-preview vs-main-preview" src={activeImage.dataUrl} alt="Generated artwork" />
              <div className="vs-result-meta">
                <strong>{activeImage.provider} · {activeImage.model}</strong>
                <span>
                  {activeImage.imageSize} · Seed {activeImage.seed} · Generated by {activeImage.model}
                </span>
                {activeImage.fallbackUsed && activeImage.primaryError && (
                  <small className="song-field-hint">
                    Fallback used ({activeImage.primaryError})
                  </small>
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

            <label className="field-label" htmlFor="vs-motion-prompt">EDITABLE MOTION PROMPT</label>
            <textarea
              id="vs-motion-prompt"
              className="text-input voice-textarea vs-motion-textarea"
              value={motionPrompt}
              onChange={e => setMotionPrompt(e.target.value)}
            />

            <div className="voice-controls">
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
                <video controls playsInline loop preload="metadata" src={animResult.videoUrl} />
                <div className="scene-card-top">
                  <span>{animResult.model || "WAN 2.2"} · {animResult.fps} FPS · {animResult.duration_seconds}s</span>
                  <button type="button" className="text-copy-btn" onClick={downloadAnimMp4}>
                    <Download size={13} /> Download MP4
                  </button>
                </div>
                <small>{animResult.resolution_note}</small>
              </div>
            )}
          </div>
        </div>
      </form>
    </section>
  );
}
