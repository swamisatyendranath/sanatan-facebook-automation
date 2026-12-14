import { useEffect, useMemo, useRef, useState } from "react";
import {
  AudioLines,
  Captions,
  Download,
  Film,
  LoaderCircle,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  WandSparkles,
  X,
} from "lucide-react";
import {
  buildDescriptiveFileName,
  exportMediaFile,
  safeParseJson,
  studioFetch,
} from "./studioApi.js";
import { extractAudioBlobsFromFile } from "./audioExtractor.js";
import {
  buildTimedSentenceCues,
  drawSingleLineCaption,
  findActiveCaptionCue,
  getProgressiveCueWords,
} from "./captionRenderer.js";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

export default function AddCaptionStudio({
  storyboardVideoBlob = null,
  storyboardTitle = "",
  storyboardCaptionScript = "",
}) {
  const [videoFile, setVideoFile] = useState(null);
  const [videoUrl, setVideoUrl] = useState("");
  const [videoUrlInput, setVideoUrlInput] = useState("");
  const [videoSourceName, setVideoSourceName] = useState("");
  const [videoDuration, setVideoDuration] = useState(0);
  const [videoDimensions, setVideoDimensions] = useState({ width: 0, height: 0 });
  const [currentTime, setCurrentTime] = useState(0);

  const [captionsEnabled, setCaptionsEnabled] = useState(true);
  const [captionLanguage, setCaptionLanguage] = useState("Hindi");
  const [captionStyle, setCaptionStyle] = useState("dialogue");
  const [scriptInput, setScriptInput] = useState("");
  const [cues, setCues] = useState([]);

  const [aiBusy, setAiBusy] = useState(false);
  const [aiStatus, setAiStatus] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [largeFileWarning, setLargeFileWarning] = useState("");
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [attachedAudioUrl, setAttachedAudioUrl] = useState("");
  const [attachedAudioDuration, setAttachedAudioDuration] = useState(0);
  const [voiceBusy, setVoiceBusy] = useState(false);

  const [exportBusy, setExportBusy] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportedWebmBlob, setExportedWebmBlob] = useState(null);
  const [mp4Busy, setMp4Busy] = useState(false);
  const [mp4Progress, setMp4Progress] = useState(0);
  const [mp4Status, setMp4Status] = useState("");

  const videoObjectUrlRef = useRef("");
  const previewVideoRef = useRef(null);
  const attachedAudioRef = useRef(null);

  useEffect(() => {
    if (!isPreviewPlaying) return undefined;
    let rafId = 0;
    const syncTime = () => {
      if (previewVideoRef.current) {
        setCurrentTime(previewVideoRef.current.currentTime || 0);
      }
      rafId = requestAnimationFrame(syncTime);
    };
    rafId = requestAnimationFrame(syncTime);
    return () => cancelAnimationFrame(rafId);
  }, [isPreviewPlaying]);

  function setObjectVideoUrl(nextUrl) {
    if (videoObjectUrlRef.current && videoObjectUrlRef.current.startsWith("blob:") && videoObjectUrlRef.current !== nextUrl) {
      try {
        URL.revokeObjectURL(videoObjectUrlRef.current);
      } catch {
        // ignore cleanup error
      }
    }
    videoObjectUrlRef.current = nextUrl;
    setVideoUrl(nextUrl);
  }

  useEffect(() => () => {
    if (videoObjectUrlRef.current && videoObjectUrlRef.current.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(videoObjectUrlRef.current);
      } catch {
        // ignore cleanup error
      }
    }
  }, []);

  function loadVideoBlobOrFile(fileOrBlob, fileName = "SanatanVideo.mp4") {
    const fileObj = fileOrBlob instanceof File
      ? fileOrBlob
      : new File([fileOrBlob], fileName, { type: fileOrBlob?.type || "video/webm" });
    const sizeMb = (fileObj.size / (1024 * 1024)).toFixed(2);
    setVideoFile(fileObj);
    setVideoSourceName(fileObj.name);
    setExportedWebmBlob(null);
    setAttachedAudioUrl("");
    setAttachedAudioDuration(0);
    setMp4Progress(0);
    setMp4Status("");
    setError("");
    if (fileObj.size > 300 * 1024 * 1024) {
      setLargeFileWarning(
        `Large video (${sizeMb} MB): Live preview and single-line captions work directly, though AI audio extraction or in-browser WebM/MP4 encoding may take longer or hit mobile/tablet browser memory limits on very large files.`
      );
    } else {
      setLargeFileWarning("");
    }
    setNotice(`Loaded "${fileObj.name}" (${sizeMb} MB).`);
    setCurrentTime(0);
    setObjectVideoUrl(URL.createObjectURL(fileObj));
  }

  function handleVideoSelect(event) {
    try {
      const file = event.target.files?.[0] || null;
      event.target.value = "";
      if (!file) return;
      loadVideoBlobOrFile(file, file.name);
    } catch (err) {
      setError(err?.message || "Could not read selected video file.");
    }
  }

  function handleLoadVideoUrl() {
    const raw = videoUrlInput.trim();
    if (!raw) return;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("Enter a valid http:// or https:// video URL.");
      }
      const cleanName = decodeURIComponent(parsed.pathname.split("/").pop() || "") || parsed.hostname || "RemoteVideo.mp4";
      setVideoFile(null);
      setVideoSourceName(cleanName);
      setExportedWebmBlob(null);
      setAttachedAudioUrl("");
      setAttachedAudioDuration(0);
      setMp4Progress(0);
      setMp4Status("");
      setLargeFileWarning("");
      setError("");
      setCurrentTime(0);
      setVideoDuration(0);
      setVideoDimensions({ width: 0, height: 0 });
      setObjectVideoUrl(parsed.toString());
      setNotice(`Loaded video URL: ${cleanName}`);
    } catch (err) {
      setError(err?.message || "Invalid video URL.");
    }
  }

  function applyScriptLinesLocally() {
    if (!scriptInput.trim()) return;
    const dur = Math.max(4, videoDuration || 12);
    const timed = buildTimedSentenceCues(scriptInput, dur, 64);
    setCues(timed);
    setNotice(`Split script into ${timed.length} clean single-line sentence(s).`);
    setError("");
  }

  async function prepareScriptWithAi() {
    if (!scriptInput.trim() || aiBusy) return;
    setAiBusy(true);
    setAiStatus(`Formatting ${captionLanguage} single-line captions…`);
    setError("");
    setNotice("");
    try {
      const dur = Math.max(4, videoDuration || 15);
      const resp = await studioFetch(`${API}/api/captions/prepare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: scriptInput.trim(),
          target_language: captionLanguage,
          caption_style: captionStyle,
          duration_seconds: dur,
        }),
      });
      const data = await safeParseJson(resp);
      if (!resp.ok) throw new Error(data.detail || "Could not prepare captions.");
      const prepared = Array.isArray(data.cues)
        ? data.cues
          .map((c, idx) => ({
            id: `ai-${idx + 1}`,
            start_sec: Number(c.start_sec ?? 0),
            end_sec: Number(c.end_sec ?? (idx + 1) * 3),
            text: String(c.text || "").trim(),
          }))
          .filter(c => c.text)
        : [];
      if (!prepared.length) throw new Error("Gemini returned no caption lines.");
      setCues(prepared);
      setScriptInput(prepared.map(c => c.text).join("\n"));
      setNotice(`Ready! ${prepared.length} single-line ${captionLanguage} ${captionStyle} captions prepared.`);
    } catch (err) {
      setError(err?.message || "Caption formatting failed.");
    } finally {
      setAiBusy(false);
      setAiStatus("");
    }
  }

  async function autoTranscribeVideoAudio() {
    if ((!videoFile && !videoUrl) || aiBusy) return;
    setAiBusy(true);
    setAiStatus("Extracting audio from video…");
    setError("");
    setNotice("");
    try {
      let sourceMedia = videoFile;
      if (!sourceMedia && videoUrl) {
        setAiStatus("Downloading remote video audio…");
        const fetchRes = await fetch(videoUrl);
        if (!fetchRes.ok) throw new Error(`Could not fetch video URL (HTTP ${fetchRes.status}).`);
        const blob = await fetchRes.blob();
        sourceMedia = new File([blob], videoSourceName || "remote-video.mp4", { type: blob.type || "video/mp4" });
      }
      const extracted = await extractAudioBlobsFromFile(sourceMedia, msg => setAiStatus(msg));
      if (extracted.hasAudibleSound === false) {
        throw new Error(
          "This video contains silence (no spoken audio track). Type or paste your Hindi/English lines below and click \"Generate & Attach Audio\", or upload a video with speech."
        );
      }
      const audioBlob = extracted.mp3Blob || extracted.wavBlob;
      if (!audioBlob) throw new Error("Could not extract audio from this video.");
      if (audioBlob.size > 13.5 * 1024 * 1024) {
        throw new Error("Extracted audio exceeds 13.5 MB upload limit. Use a shorter clip or paste sentences below.");
      }
      setAiStatus(`Transcribing full-sentence ${captionLanguage} captions…`);
      const form = new FormData();
      form.append("audio", audioBlob, extracted.mp3Blob ? "track.mp3" : "track.wav");
      form.append("target_language", captionLanguage);
      form.append("caption_style", captionStyle);
      form.append("duration_seconds", String(Math.max(2, videoDuration || 20)));

      const resp = await studioFetch(`${API}/api/captions/prepare`, {
        method: "POST",
        body: form,
      });
      const data = await safeParseJson(resp);
      if (!resp.ok) throw new Error(data.detail || "Could not transcribe video audio.");
      const transcribed = Array.isArray(data.cues)
        ? data.cues
          .map((c, idx) => ({
            id: `tr-${idx + 1}`,
            start_sec: Number(c.start_sec ?? 0),
            end_sec: Number(c.end_sec ?? (idx + 1) * 3),
            text: String(c.text || "").trim(),
          }))
          .filter(c => c.text)
        : [];
      if (!transcribed.length) throw new Error("No speech lines detected in video audio.");
      setCues(transcribed);
      setScriptInput(transcribed.map(c => c.text).join("\n"));
      setCaptionsEnabled(true);
      setNotice(`Transcribed ${transcribed.length} single-line ${captionLanguage} captions from your video!`);
    } catch (err) {
      setError(err?.message || "Could not generate captions from video audio.");
    } finally {
      setAiBusy(false);
      setAiStatus("");
    }
  }

  async function generateAndAttachVoiceover() {
    const cleanScript = scriptInput.trim();
    if (!cleanScript || voiceBusy) return;
    setVoiceBusy(true);
    setError("");
    setNotice("");
    try {
      const resp = await studioFetch(`${API}/api/voiceover/gemini`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: cleanScript,
          language: captionLanguage,
          voice_preset: captionLanguage === "Hindi" ? "male_hindi" : "Aoede",
          project_title: videoSourceName || storyboardTitle || "CaptionVoiceover",
        }),
      });
      const data = await safeParseJson(resp);
      if (!resp.ok || !data.audio_data) {
        throw new Error(data.detail || "Could not generate dialogue/narration audio.");
      }
      const audioUrl = `data:${data.mime_type || "audio/wav"};base64,${data.audio_data}`;
      setAttachedAudioUrl(audioUrl);
      const measuredDur = await new Promise(resolve => {
        const el = new Audio(audioUrl);
        el.onloadedmetadata = () => resolve(Number(el.duration) || 0);
        el.onerror = () => resolve(0);
      });
      setAttachedAudioDuration(measuredDur);
      const targetDur = Math.max(2, videoDuration || measuredDur || 6);
      setCues(buildTimedSentenceCues(cleanScript, targetDur, 64));
      setNotice(
        `Attached ${captionLanguage} ${captionStyle} audio (${data.provider || "TTS"}${measuredDur ? ` · ${measuredDur.toFixed(1)}s` : ""}) and synced word-by-word captions.`
      );
    } catch (err) {
      setError(err?.message || "Failed to generate speech audio.");
    } finally {
      setVoiceBusy(false);
    }
  }

  function updateCueField(index, field, value) {
    setCues(curr =>
      curr.map((cue, idx) => (idx === index ? { ...cue, [field]: value } : cue))
    );
  }

  function addCueLine() {
    const lastEnd = cues.length ? Number(cues[cues.length - 1].end_sec || 0) : 0;
    const durMax = videoDuration || lastEnd + 4;
    const nextStart = Number(Math.min(durMax, lastEnd).toFixed(2));
    const nextEnd = Number(Math.max(nextStart + 1.5, Math.min(durMax || nextStart + 3, nextStart + 3)).toFixed(2));
    setCues(curr => [...curr, { id: `cue-${Date.now()}`, start_sec: nextStart, end_sec: nextEnd, text: "" }]);
  }

  const activePreviewCue = useMemo(() => {
    if (!captionsEnabled) return null;
    return findActiveCaptionCue(cues, currentTime);
  }, [captionsEnabled, cues, currentTime]);

  const progressivePreview = useMemo(() => {
    if (!captionsEnabled) return null;
    if (activePreviewCue?.text) {
      return getProgressiveCueWords(activePreviewCue, currentTime);
    }
    if (currentTime === 0 && cues[0]?.text) {
      return getProgressiveCueWords(cues[0], 0);
    }
    return null;
  }, [captionsEnabled, activePreviewCue, cues, currentTime]);

  async function renderAndDownloadCaptionedWebm() {
    if (!videoUrl || exportBusy) return;
    if (captionsEnabled && !cues.some(c => String(c.text || "").trim())) {
      setError("Add or auto-generate at least one caption sentence, or switch Captions to Off.");
      return;
    }
    if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) {
      setError("This browser does not support video caption export. Use Chrome on desktop/tablet.");
      return;
    }

    setExportBusy(true);
    setExportProgress(1);
    setError("");
    setNotice("");

    let stream;
    let audioContext;
    const vid = document.createElement("video");
    vid.playsInline = true;
    vid.preload = "auto";
    vid.crossOrigin = "anonymous";
    vid.src = videoUrl;

    try {
      await new Promise((resolve, reject) => {
        vid.onloadedmetadata = resolve;
        vid.onerror = () => reject(new Error("Could not load video for caption export."));
        vid.load();
      });

      const rawW = vid.videoWidth || 1280;
      const rawH = vid.videoHeight || 720;
      const maxLong = 1280;
      const scale = Math.min(1, maxLong / Math.max(rawW, rawH));
      const width = Math.max(360, Math.round((rawW * scale) / 2) * 2);
      const height = Math.max(360, Math.round((rawH * scale) / 2) * 2);
      const totalSec = Math.max(0.5, vid.duration || videoDuration || 5);

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");

      const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find(t =>
        MediaRecorder.isTypeSupported(t)
      );
      if (!mimeType) throw new Error("No supported WebM encoder found in this browser.");

      stream = canvas.captureStream(24);
      let attachedVoiceSource = null;
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        try {
          audioContext = new AudioContextClass();
          if (audioContext.state === "suspended") await audioContext.resume();
          const audioDest = audioContext.createMediaStreamDestination();
          if (attachedAudioUrl) {
            const voiceBytes = await (await fetch(attachedAudioUrl)).arrayBuffer();
            const voiceBuf = await audioContext.decodeAudioData(voiceBytes);
            attachedVoiceSource = audioContext.createBufferSource();
            attachedVoiceSource.buffer = voiceBuf;
            attachedVoiceSource.connect(audioDest);
            vid.muted = true;
          } else {
            const source = audioContext.createMediaElementSource(vid);
            source.connect(audioDest);
          }
          audioDest.stream.getAudioTracks().forEach(track => stream.addTrack(track));
        } catch {
          // Video may have no audio track or restricted element capture; proceed cleanly.
        }
      }

      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_500_000 });
      const chunks = [];
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      const stopped = new Promise((resolve, reject) => {
        recorder.onstop = resolve;
        recorder.onerror = () => reject(new Error("Video caption recording failed."));
      });

      vid.currentTime = 0;
      recorder.start(250);
      if (attachedVoiceSource) {
        attachedVoiceSource.start();
      }
      await vid.play().catch(() => {
        vid.muted = true;
        return vid.play();
      });

      await new Promise(resolve => {
        function drawFrame() {
          ctx.fillStyle = "#080707";
          ctx.fillRect(0, 0, width, height);
          if (vid.readyState >= 2 && vid.videoWidth > 0) {
            ctx.drawImage(vid, 0, 0, width, height);
          }
          if (captionsEnabled) {
            const cue = findActiveCaptionCue(cues, vid.currentTime);
            if (cue?.text) {
              drawSingleLineCaption(ctx, cue.text, {
                width,
                height,
                captionStyle,
                cue,
                currentSec: vid.currentTime,
              });
            }
          }
          setExportProgress(Math.min(99, Math.round((vid.currentTime / totalSec) * 100)));
          if (vid.ended || vid.currentTime >= totalSec - 0.03) {
            resolve();
            return;
          }
          requestAnimationFrame(drawFrame);
        }
        requestAnimationFrame(drawFrame);
      });

      vid.pause();
      recorder.stop();
      await stopped;
      if (audioContext) await audioContext.close().catch(() => {});

      const outBlob = new Blob(chunks, { type: mimeType });
      setExportedWebmBlob(outBlob);
      const fileName = buildDescriptiveFileName({
        prefix: captionsEnabled ? `Captioned_${captionLanguage}` : "CleanVideo",
        title: (videoSourceName || videoFile?.name || "SanatanVideo").replace(/\.[^/.]+$/, ""),
        fallback: "Video",
        ext: "webm",
      });
      await exportMediaFile({
        blob: outBlob,
        fileName,
        title: fileName,
        apiBase: API,
      });
      setExportProgress(100);
      setNotice(`Exported "${fileName}" cleanly! You can also click Export MP4 below.`);
    } catch (err) {
      setError(err?.message || "Could not export video with captions.");
    } finally {
      try { vid.pause(); vid.removeAttribute("src"); } catch { /* ignore */ }
      if (stream) stream.getTracks().forEach(track => track.stop());
      setExportBusy(false);
    }
  }

  async function convertExportedToMp4() {
    if (!exportedWebmBlob || mp4Busy) return;
    setMp4Busy(true);
    setMp4Progress(2);
    setMp4Status("Loading MP4 converter…");
    setError("");
    let ffmpeg;
    const engineUrls = [];
    try {
      const [{ FFmpeg }, { fetchFile }] = await Promise.all([import("@ffmpeg/ffmpeg"), import("@ffmpeg/util")]);
      ffmpeg = new FFmpeg();
      ffmpeg.on("progress", ({ progress }) => {
        const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
        setMp4Progress(25 + Math.round(pct * 0.7));
        setMp4Status(pct >= 100 ? "Finishing MP4…" : `Encoding MP4… ${pct}%`);
      });
      const baseURL = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";
      async function fetchAsset(url, mime) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Could not load converter asset (HTTP ${res.status})`);
        const blobUrl = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: mime }));
        engineUrls.push(blobUrl);
        return blobUrl;
      }
      const coreURL = await fetchAsset(`${baseURL}/ffmpeg-core.js`, "text/javascript");
      const wasmURL = await fetchAsset(`${baseURL}/ffmpeg-core.wasm`, "application/wasm");
      await ffmpeg.load({ coreURL, wasmURL });
      setMp4Progress(25);
      setMp4Status("Writing video…");
      await ffmpeg.writeFile("caption-in.webm", await fetchFile(exportedWebmBlob));
      await ffmpeg.exec([
        "-i",
        "caption-in.webm",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "24",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        "caption-out.mp4",
      ]);
      const output = await ffmpeg.readFile("caption-out.mp4");
      const mp4Blob = new Blob([output.buffer], { type: "video/mp4" });
      const mp4FileName = buildDescriptiveFileName({
        prefix: captionsEnabled ? `Captioned_${captionLanguage}` : "CleanVideo",
        title: (videoSourceName || videoFile?.name || "SanatanVideo").replace(/\.[^/.]+$/, ""),
        fallback: "Video",
        ext: "mp4",
      });
      await exportMediaFile({ blob: mp4Blob, fileName: mp4FileName, title: mp4FileName, apiBase: API });
      setMp4Progress(100);
      setMp4Status("MP4 export complete!");
    } catch (err) {
      setError(err?.message || "MP4 conversion failed on this device; your WebM download above still works.");
      setMp4Status("");
    } finally {
      if (ffmpeg) ffmpeg.terminate();
      engineUrls.forEach(u => URL.revokeObjectURL(u));
      setMp4Busy(false);
    }
  }

  return (
    <section className="content caption-studio">
      <div className="page-heading">
        <div className="eyebrow"><span /> CLEAN AI VIDEO SUBTITLES</div>
        <h1>Add <em>Caption.</em></h1>
        <p>
          Upload any video and add clean, single-line full-sentence captions in Hindi or English for dialogue or narration — or keep captions Off.
        </p>
      </div>

      <div className="caption-studio-grid">
        <div className="form-panel">
          <div className="voice-section-title"><Captions size={17} /><strong>01 · Upload Video &amp; Caption Controls</strong></div>

          <label className="field-label">VIDEO FILE (.MP4, .WEBM, .MOV, .MKV, .AVI)</label>
          <div className="extract-upload-dropzone" style={{ marginBottom: "10px" }}>
            <input
              type="file"
              accept="video/*,audio/*,.mp4,.webm,.mov,.mkv,.avi"
              className="extract-upload-overlay-input"
              onClick={e => { e.currentTarget.value = ""; }}
              onChange={handleVideoSelect}
              aria-label="Upload video file to add captions"
            />
            <div className="extract-upload-visual">
              <span className="primary-btn extract-upload-pill">
                <Upload size={15} />
                Upload Video
              </span>
              <div className="extract-upload-meta">
                <strong>{videoSourceName || "Tap Upload Video to choose a video file"}</strong>
                <span>
                  {videoFile
                    ? `${(videoFile.size / (1024 * 1024)).toFixed(2)} MB${videoDuration ? ` · ${videoDuration.toFixed(1)}s` : ""}${videoDimensions.width ? ` · ${videoDimensions.width}×${videoDimensions.height}` : ""} · Tap again to switch`
                    : videoUrl
                      ? `URL loaded${videoDuration ? ` · ${videoDuration.toFixed(1)}s` : ""}${videoDimensions.width ? ` · ${videoDimensions.width}×${videoDimensions.height}` : ""}`
                      : "Supports MP4, WebM, MOV, MKV, AVI (including >300 MB files)"}
                </span>
              </div>
            </div>
          </div>
          <div className="caption-url-row" style={{ marginBottom: "12px" }}>
            <input
              type="url"
              className="text-input caption-url-input"
              value={videoUrlInput}
              onChange={(e) => setVideoUrlInput(e.target.value)}
              placeholder="Or load video from URL (https://.../video.mp4)"
              aria-label="Load video from URL"
            />
            <button
              type="button"
              className="secondary-btn caption-url-load-btn"
              onClick={handleLoadVideoUrl}
              disabled={!videoUrlInput.trim()}
            >
              Load Video from URL
            </button>
          </div>
          {largeFileWarning && (
            <div className="notice" role="status" style={{ marginTop: 0, marginBottom: "12px", borderColor: "#8a5a18", background: "#24190a", color: "#f7c56e" }}>
              {largeFileWarning}
            </div>
          )}

          {storyboardVideoBlob && (
            <button
              type="button"
              className="secondary-btn"
              style={{ marginBottom: "12px", width: "100%" }}
              onClick={() => {
                loadVideoBlobOrFile(storyboardVideoBlob, `${storyboardTitle || "StoryboardDraft"}.webm`);
                if (storyboardCaptionScript.trim() && !scriptInput.trim()) {
                  setScriptInput(storyboardCaptionScript.trim());
                }
              }}
            >
              <Film size={15} /> Use Rendered Storyboard Draft
            </button>
          )}

          <div className="caption-control-row">
            <div>
              <label className="field-label">CAPTIONS</label>
              <div className="caption-pill-group">
                <button
                  type="button"
                  className={captionsEnabled ? "gender-choice active" : "gender-choice"}
                  onClick={() => setCaptionsEnabled(true)}
                >
                  On
                </button>
                <button
                  type="button"
                  className={!captionsEnabled ? "gender-choice active" : "gender-choice"}
                  onClick={() => setCaptionsEnabled(false)}
                >
                  Off
                </button>
              </div>
            </div>

            <div>
              <label className="field-label">CAPTION LANGUAGE</label>
              <div className="caption-pill-group">
                <button
                  type="button"
                  className={captionLanguage === "Hindi" ? "gender-choice active" : "gender-choice"}
                  onClick={() => setCaptionLanguage("Hindi")}
                  disabled={!captionsEnabled}
                >
                  Hindi
                </button>
                <button
                  type="button"
                  className={captionLanguage === "English" ? "gender-choice active" : "gender-choice"}
                  onClick={() => setCaptionLanguage("English")}
                  disabled={!captionsEnabled}
                >
                  English
                </button>
              </div>
            </div>

            <div>
              <label className="field-label">CAPTION TYPE</label>
              <div className="caption-pill-group">
                <button
                  type="button"
                  className={captionStyle === "dialogue" ? "gender-choice active" : "gender-choice"}
                  onClick={() => setCaptionStyle("dialogue")}
                  disabled={!captionsEnabled}
                >
                  Dialogue
                </button>
                <button
                  type="button"
                  className={captionStyle === "narration" ? "gender-choice active" : "gender-choice"}
                  onClick={() => setCaptionStyle("narration")}
                  disabled={!captionsEnabled}
                >
                  Narration
                </button>
              </div>
            </div>
          </div>

          <div className="settings-actions" style={{ marginTop: "12px" }}>
            <button
              type="button"
              className="secondary-btn"
              onClick={autoTranscribeVideoAudio}
              disabled={(!videoFile && !videoUrl) || aiBusy || voiceBusy || !captionsEnabled}
            >
              {aiBusy ? <LoaderCircle className="spin" size={14} /> : <AudioLines size={14} />}
              Auto-Generate from Video Audio ({captionLanguage})
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={generateAndAttachVoiceover}
              disabled={!scriptInput.trim() || voiceBusy || aiBusy}
              title="Generate spoken Hindi/English dialogue or narration audio for silent animated videos"
            >
              {voiceBusy ? <LoaderCircle className="spin" size={14} /> : <AudioLines size={14} />}
              {voiceBusy ? "Generating Audio…" : `Generate & Attach ${captionLanguage} Audio`}
            </button>
          </div>

          {attachedAudioUrl && (
            <div style={{ marginTop: "10px", display: "grid", gap: "4px" }}>
              <label className="field-label" style={{ margin: 0 }}>
                ATTACHED {captionLanguage.toUpperCase()} {captionStyle.toUpperCase()} AUDIO{attachedAudioDuration ? ` (${attachedAudioDuration.toFixed(1)}s)` : ""}
              </label>
              <audio ref={attachedAudioRef} controls src={attachedAudioUrl} style={{ width: "100%" }} />
            </div>
          )}

          <div className="song-label-row" style={{ marginTop: "14px", marginBottom: "6px", flexWrap: "wrap", gap: "8px" }}>
            <label className="field-label" style={{ margin: 0 }}>FULL-SENTENCE SCRIPT / CAPTIONS (1 SENTENCE PER LINE)</label>
            <div className="song-label-actions">
              <button
                type="button"
                className="text-copy-btn"
                onClick={prepareScriptWithAi}
                disabled={!scriptInput.trim() || aiBusy || !captionsEnabled}
              >
                <WandSparkles size={12} /> AI Format / Translate ({captionLanguage})
              </button>
              <button
                type="button"
                className="song-clear-btn"
                onClick={() => { setScriptInput(""); setCues([]); }}
                disabled={!scriptInput.trim() && !cues.length}
              >
                <X size={12} /> Clear
              </button>
            </div>
          </div>

          <textarea
            className="text-input"
            rows={5}
            value={scriptInput}
            onChange={e => setScriptInput(e.target.value)}
            placeholder={
              captionLanguage === "Hindi"
                ? "यहाँ संवाद या narration लिखें — हर वाक्य एक साफ लाइन में दिखेगा।\nजैसे: जब मन शांत होता है, तब प्रभु की कृपा अनुभव होती है।"
                : "Paste your dialogue or narration sentences here — one clean sentence will show at a time."
            }
          />

          <div className="settings-actions" style={{ marginTop: "8px" }}>
            <button
              type="button"
              className="secondary-btn"
              onClick={applyScriptLinesLocally}
              disabled={!scriptInput.trim() || !captionsEnabled}
            >
              <Sparkles size={14} /> Apply Sentences to Timeline
            </button>
            <button
              type="button"
              className="text-copy-btn"
              onClick={addCueLine}
              disabled={!captionsEnabled}
            >
              <Plus size={13} /> Add Line
            </button>
          </div>

          {cues.length > 0 && captionsEnabled && (
            <div className="caption-cue-list">
              <label className="field-label" style={{ marginTop: "10px" }}>TIMED SINGLE-LINE CUES ({cues.length})</label>
              {cues.map((cue, idx) => (
                <div key={cue.id || idx} className="caption-cue-item">
                  <div className="caption-cue-times">
                    <label>
                      <span>Start</span>
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        value={cue.start_sec}
                        onChange={e => updateCueField(idx, "start_sec", Number(e.target.value))}
                      />
                    </label>
                    <label>
                      <span>End</span>
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        value={cue.end_sec}
                        onChange={e => updateCueField(idx, "end_sec", Number(e.target.value))}
                      />
                    </label>
                    <button
                      type="button"
                      className="song-clear-btn"
                      onClick={() => setCues(curr => curr.filter((_, i) => i !== idx))}
                      aria-label={`Remove line ${idx + 1}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                  <input
                    className="text-input caption-cue-text-input"
                    type="text"
                    value={cue.text}
                    onChange={e => updateCueField(idx, "text", e.target.value)}
                    placeholder={`Sentence ${idx + 1}…`}
                  />
                </div>
              ))}
            </div>
          )}

          {aiBusy && aiStatus && (
            <div className="notice" role="status"><LoaderCircle className="spin" size={14} /> {aiStatus}</div>
          )}
          {notice && <div className="notice">{notice}</div>}
          {error && <div className="notice">{error}</div>}
        </div>

        <div className="form-panel">
          <div className="voice-section-title"><Film size={17} /><strong>02 · Live Single-Line Preview &amp; Export</strong></div>

          {videoUrl ? (
            <div className="caption-preview-stage">
              <video
                ref={previewVideoRef}
                controls
                playsInline
                preload="metadata"
                src={videoUrl}
                onLoadedMetadata={e => {
                  const vid = e.currentTarget;
                  const dur = Number(vid.duration) || 0;
                  setVideoDuration(dur);
                  setVideoDimensions({ width: vid.videoWidth || 0, height: vid.videoHeight || 0 });
                  if (!cues.length && scriptInput.trim()) {
                    setCues(buildTimedSentenceCues(scriptInput, dur || 12, 64));
                  }
                }}
                onPlay={e => {
                  setIsPreviewPlaying(true);
                  if (attachedAudioRef.current) {
                    attachedAudioRef.current.currentTime = e.currentTarget.currentTime || 0;
                    attachedAudioRef.current.play().catch(() => {});
                  }
                }}
                onPause={() => {
                  setIsPreviewPlaying(false);
                  if (attachedAudioRef.current) attachedAudioRef.current.pause();
                }}
                onEnded={() => {
                  setIsPreviewPlaying(false);
                  if (attachedAudioRef.current) attachedAudioRef.current.pause();
                }}
                onTimeUpdate={e => setCurrentTime(e.currentTarget.currentTime)}
                onSeeked={e => {
                  const t = e.currentTarget.currentTime;
                  setCurrentTime(t);
                  if (attachedAudioRef.current) attachedAudioRef.current.currentTime = t;
                }}
              />
              {captionsEnabled && progressivePreview?.words?.length > 0 && (
                <div className={`caption-live-overlay ${captionStyle}`}>
                  {progressivePreview.words.map((word, idx) => (
                    <span
                      key={`${activePreviewCue?.id || "preview"}-${idx}-${word}`}
                      className={`caption-live-word${idx === progressivePreview.activeIndex ? " active" : ""}`}
                    >
                      {word}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="empty-state" style={{ minHeight: "240px" }}>
              <Film size={32} />
              <h3>No video selected yet</h3>
              <p>Upload an MP4/WebM/MOV clip on the left to preview single-line bottom captions live.</p>
            </div>
          )}

          <div className="settings-actions" style={{ marginTop: "14px" }}>
            <button
              type="button"
              className="primary-btn"
              onClick={renderAndDownloadCaptionedWebm}
              disabled={!videoUrl || exportBusy}
            >
              {exportBusy ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
              {exportBusy
                ? `Rendering Video ${exportProgress}%`
                : captionsEnabled
                  ? `Export Video with ${captionLanguage} Captions`
                  : "Export Clean Video (Captions Off)"}
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={convertExportedToMp4}
              disabled={!exportedWebmBlob || mp4Busy}
            >
              {mp4Busy ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
              {mp4Busy ? `Converting MP4 ${mp4Progress}%` : "Export MP4"}
            </button>
          </div>
          {(mp4Busy || mp4Status) && (
            <div className="mp4-progress-panel" style={{ marginTop: "10px" }} role="status">
              <div className="mp4-progress-copy"><span>{mp4Status}</span><strong>{mp4Progress}%</strong></div>
              <div className="mp4-progress-track"><div className="mp4-progress-fill" style={{ width: `${mp4Progress}%` }} /></div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
