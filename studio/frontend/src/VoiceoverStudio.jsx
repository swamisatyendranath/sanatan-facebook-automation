import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import {
  CURATED_TODDLER_PRESETS,
  VOICE_AGE_CATEGORIES,
  buildDescriptiveFileName,
  exportMediaFile,
  fetchWithWakeRetry,
  formatApiError,
  getStudioAccessToken,
  safeParseJson,
  studioFetch,
} from "./studioApi.js";
import {
  buildExtractedFileNames,
  encodeWavBlobToMp3,
  extractAudioBlobsFromFile,
} from "./audioExtractor.js";
import { SecureStorage } from "@aparajita/capacitor-secure-storage";
import {
  AudioLines,
  Download,
  Film,
  LoaderCircle,
  Mic2,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  WandSparkles,
  X,
} from "lucide-react";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

const VOICE_MEDIA_DB = "sanatan-studio-media";
const VOICE_MEDIA_DB_VERSION = 6;
const VOICE_MEDIA_STORE = "voiceovers";
const VOICE_KEYS = {
  tts: "__voice_studio_tts",
  cloneAudio: "__voice_studio_clone",
  extracted: "__voice_studio_extracted",
  sample: "__voice_studio_sample",
};

function openVoiceMediaDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(VOICE_MEDIA_DB, VOICE_MEDIA_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("scene-images")) db.createObjectStore("scene-images", { keyPath: "key" });
      if (!db.objectStoreNames.contains(VOICE_MEDIA_STORE)) db.createObjectStore(VOICE_MEDIA_STORE, { keyPath: "projectId" });
      if (!db.objectStoreNames.contains("scene-audio")) db.createObjectStore("scene-audio", { keyPath: "key" });
      if (!db.objectStoreNames.contains("scene-videos")) db.createObjectStore("scene-videos", { keyPath: "key" });
      if (!db.objectStoreNames.contains("sound-effects")) db.createObjectStore("sound-effects", { keyPath: "projectId" });
      if (!db.objectStoreNames.contains("sound-library")) db.createObjectStore("sound-library", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function saveVoiceMediaRecord(key, payload) {
  let db;
  try {
    db = await openVoiceMediaDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(VOICE_MEDIA_STORE, "readwrite");
      tx.objectStore(VOICE_MEDIA_STORE).put({ projectId: key, ...payload });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore IndexedDB quota or private-browsing failures silently.
  } finally {
    db?.close();
  }
}

async function loadVoiceMediaRecord(key) {
  let db;
  try {
    db = await openVoiceMediaDB();
    return await new Promise((resolve, reject) => {
      const req = db.transaction(VOICE_MEDIA_STORE, "readonly").objectStore(VOICE_MEDIA_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

async function deleteVoiceMediaRecord(key) {
  let db;
  try {
    db = await openVoiceMediaDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(VOICE_MEDIA_STORE, "readwrite");
      tx.objectStore(VOICE_MEDIA_STORE).delete(key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore cleanup errors.
  } finally {
    db?.close();
  }
}

function base64ToBlob(base64Data, mimeType = "audio/wav") {
  const binary = atob(base64Data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

const voices = [
  ["Zephyr", "Bright · clear"], ["Puck", "Upbeat · lively"], ["Charon", "Informative · deep"], ["Kore", "Firm · confident"],
  ["Fenrir", "Excitable · energetic"], ["Leda", "Youthful · warm"], ["Orus", "Firm · steady"], ["Aoede", "Breezy · expressive"],
  ["Callirrhoe", "Easy-going · natural"], ["Autonoe", "Bright · gentle"], ["Enceladus", "Breathy · soft"], ["Iapetus", "Clear · measured"],
  ["Umbriel", "Easy-going · calm"], ["Algieba", "Smooth · rich"], ["Despina", "Smooth · friendly"], ["Erinome", "Clear · gentle"],
  ["Algenib", "Gravelly · textured"], ["Rasalgethi", "Informative · mature"], ["Laomedeia", "Upbeat · warm"], ["Achernar", "Soft · clear"],
  ["Alnilam", "Firm · resonant"], ["Schedar", "Even · composed"], ["Gacrux", "Mature · warm"], ["Pulcherrima", "Forward · bright"],
  ["Achird", "Friendly · natural"], ["Zubenelgenubi", "Casual · relaxed"], ["Vindemiatrix", "Gentle · melodic"], ["Sadachbia", "Lively · expressive"],
  ["Sadaltager", "Knowledgeable · calm"], ["Sulafat", "Warm · smooth"],
];

const MALE_VOICE_NAMES = [
  "Achird", "Algenib", "Algieba", "Alnilam", "Charon", "Enceladus", "Fenrir", "Iapetus",
  "Orus", "Puck", "Rasalgethi", "Sadachbia", "Sadaltager", "Schedar", "Umbriel", "Zubenelgenubi",
];
const FEMALE_VOICE_NAMES = [
  "Achernar", "Aoede", "Autonoe", "Callirrhoe", "Despina", "Erinome", "Gacrux",
  "Kore", "Laomedeia", "Leda", "Pulcherrima", "Sulafat", "Vindemiatrix", "Zephyr",
];

export default function VoiceoverStudio({ initialSection = "" }) {
  const [textValue, setTextValue] = useState("");
  const [language, setLanguage] = useState("Hindi");
  const [ageCategory, setAgeCategory] = useState("adult_male");
  const [gender, setGender] = useState("Male");
  const [voice, setVoice] = useState("Charon");
  const [delivery, setDelivery] = useState("documentary");
  const [pace, setPace] = useState("measured");
  const [emotion, setEmotion] = useState("warm");
  const [accent, setAccent] = useState("Indian Hindi");
  const [audioUrl, setAudioUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [voicePreviewBusy, setVoicePreviewBusy] = useState(false);
  const [voicePreviewUrl, setVoicePreviewUrl] = useState("");
  const [voicePreviewName, setVoicePreviewName] = useState("");

  // Phase 3: Expressive Hindi Voice Cloning & Curated Toddler Profiles
  const [curatedPresets, setCuratedPresets] = useState(CURATED_TODDLER_PRESETS);
  const [selectedCuratedPresetId, setSelectedCuratedPresetId] = useState("");
  const [cloneFile, setCloneFile] = useState(null);
  const [cloneText, setCloneText] = useState("");
  const [clonePronunciationRules, setClonePronunciationRules] = useState("");
  const [pronunciationPreview, setPronunciationPreview] = useState(null);
  const [pronunciationPreviewBusy, setPronunciationPreviewBusy] = useState(false);
  const [cloneSpeed, setCloneSpeed] = useState("1.00");
  const [cloneExpressiveness, setCloneExpressiveness] = useState("0.78");
  const [toddlerArticulation, setToddlerArticulation] = useState(false);
  const [cloneEngine, setCloneEngine] = useState("auto");
  const [cloneConsent, setCloneConsent] = useState(false);
  const [cloneBusy, setCloneBusy] = useState(false);
  const [cloneError, setCloneError] = useState("");
  const [cloneMessage, setCloneMessage] = useState("");
  const [cloneAudioUrl, setCloneAudioUrl] = useState("");
  const [cloneAudioBase64, setCloneAudioBase64] = useState("");
  const [cloneAudioMime, setCloneAudioMime] = useState("audio/wav");
  const [cloneVoiceId, setCloneVoiceId] = useState("");
  const [cloneVoices, setCloneVoices] = useState([]);
  const [cloneVoiceName, setCloneVoiceName] = useState("My Sanatan Voice");
  const [cloneProfileLoading, setCloneProfileLoading] = useState(false);
  const [cloneDeleteBusy, setCloneDeleteBusy] = useState(false);
  const [cloneStatusInfo, setCloneStatusInfo] = useState(null);
  const [accessToken, setAccessToken] = useState("");
  const [accessInput, setAccessInput] = useState("");
  const [accessUnlocked, setAccessUnlocked] = useState(false);
  const [accessStorageReady, setAccessStorageReady] = useState(false);
  const [undoClear, setUndoClear] = useState(null);
  const [narrationEnhanceBusy, setNarrationEnhanceBusy] = useState(false);
  const [narrationEnhanceNote, setNarrationEnhanceNote] = useState("");
  const [sonexSessionKey, setSonexSessionKey] = useState(() => {
    try { return localStorage.getItem("sanatan_sonex_api_key") || ""; } catch { return ""; }
  });
  const [sonexKeyInput, setSonexKeyInput] = useState("");
  const [sonexKeyBusy, setSonexKeyBusy] = useState(false);
  const [sonexConfigOpen, setSonexConfigOpen] = useState(true);
  const [sonexKeyNote, setSonexKeyNote] = useState("");

  // Video-to-Audio Extractor state
  const [extractVideoFile, setExtractVideoFile] = useState(null);
  const [extractBusy, setExtractBusy] = useState(false);
  const [extractStatusText, setExtractStatusText] = useState("");
  const [extractError, setExtractError] = useState("");
  const [extractMessage, setExtractMessage] = useState("");
  const [extractedWavBlob, setExtractedWavBlob] = useState(null);
  const [extractedMp3Blob, setExtractedMp3Blob] = useState(null);
  const [extractedWavName, setExtractedWavName] = useState("");
  const [extractedMp3Name, setExtractedMp3Name] = useState("");
  const [extractedUrl, setExtractedUrl] = useState("");
  const [extractedFileName, setExtractedFileName] = useState("");
  const [mp3EncodeBusy, setMp3EncodeBusy] = useState(false);
  const [ttsOutputMeta, setTtsOutputMeta] = useState(null);
  const [cloneOutputMeta, setCloneOutputMeta] = useState(null);
  const [extractedMeta, setExtractedMeta] = useState(null);
  const extractedUrlRef = useRef("");

  function updateExtractedObjectUrl(nextUrl) {
    if (extractedUrlRef.current && extractedUrlRef.current.startsWith("blob:") && extractedUrlRef.current !== nextUrl) {
      try {
        URL.revokeObjectURL(extractedUrlRef.current);
      } catch {
        // Ignore cleanup errors.
      }
    }
    extractedUrlRef.current = nextUrl;
    setExtractedUrl(nextUrl);
  }

  useEffect(() => {
    if (initialSection === "extract-audio") {
      const timer = window.setTimeout(() => {
        document.getElementById("video-audio-extractor")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 120);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [initialSection]);

  useEffect(() => {
    let active = true;
    (async () => {
      const [ttsRec, cloneRec, extractedRec, sampleRec] = await Promise.all([
        loadVoiceMediaRecord(VOICE_KEYS.tts),
        loadVoiceMediaRecord(VOICE_KEYS.cloneAudio),
        loadVoiceMediaRecord(VOICE_KEYS.extracted),
        loadVoiceMediaRecord(VOICE_KEYS.sample),
      ]);
      if (!active) return;

      if (ttsRec?.dataUrl) {
        setAudioUrl(ttsRec.dataUrl);
        setTtsOutputMeta({
          fileName: ttsRec.fileName || "voiceover.wav",
          provider: ttsRec.provider || "Gemini TTS",
          voiceName: ttsRec.voiceName || "",
          updatedAt: ttsRec.updatedAt || "",
          restored: true,
        });
      }

      if (cloneRec?.audioBase64) {
        try {
          const mime = cloneRec.mimeType || "audio/wav";
          const blob = base64ToBlob(cloneRec.audioBase64, mime);
          setCloneAudioBase64(cloneRec.audioBase64);
          setCloneAudioMime(mime);
          updateCloneAudioObjectUrl(URL.createObjectURL(blob));
          setCloneOutputMeta({
            fileName: cloneRec.fileName || "cloned_voice.wav",
            provider: cloneRec.provider || "Voice Clone Studio",
            voiceName: cloneRec.voiceName || "",
            updatedAt: cloneRec.updatedAt || "",
            restored: true,
          });
        } catch {
          // Ignore malformed cached audio.
        }
      }

      if (extractedRec?.wavBlob) {
        try {
          setExtractedWavBlob(extractedRec.wavBlob);
          setExtractedMp3Blob(extractedRec.mp3Blob || null);
          setExtractedWavName(extractedRec.wavFileName || "");
          setExtractedMp3Name(extractedRec.mp3FileName || "");
          setExtractedFileName(extractedRec.displayFileName || extractedRec.mp3FileName || extractedRec.wavFileName || "Extracted audio preview");
          updateExtractedObjectUrl(URL.createObjectURL(extractedRec.wavBlob));
          setExtractedMeta({
            sourceFileName: extractedRec.sourceFileName || "",
            wavFileName: extractedRec.wavFileName || "",
            mp3FileName: extractedRec.mp3FileName || "",
            updatedAt: extractedRec.updatedAt || "",
            restored: true,
          });
        } catch {
          // Ignore invalid cached blob.
        }
      }

      if (sampleRec?.blob) {
        try {
          const restoredFile = new File([sampleRec.blob], sampleRec.fileName || "voice_sample.wav", {
            type: sampleRec.mimeType || sampleRec.blob.type || "audio/wav",
          });
          setCloneFile(restoredFile);
          if (sampleRec.voiceName) setCloneVoiceName(sampleRec.voiceName);
        } catch {
          // Ignore File construction errors on restricted browsers.
        }
      }
    })();

    return () => {
      active = false;
      if (extractedUrlRef.current && extractedUrlRef.current.startsWith("blob:")) {
        try {
          URL.revokeObjectURL(extractedUrlRef.current);
        } catch {
          // Ignore unmount cleanup errors.
        }
      }
    };
  }, []);

  async function handleExtractAudio(event, fileOverride = null) {
    event?.preventDefault();
    const targetFile = fileOverride || extractVideoFile;
    if (!targetFile || extractBusy) return;
    setExtractBusy(true);
    setExtractStatusText("Decoding audio track…");
    setExtractError("");
    setExtractMessage("");
    updateExtractedObjectUrl("");
    setExtractedWavBlob(null);
    setExtractedMp3Blob(null);
    setExtractedWavName("");
    setExtractedMp3Name("");
    setExtractedFileName("");
    setExtractedMeta(null);
    try {
      const result = await extractAudioBlobsFromFile(targetFile, status => setExtractStatusText(status));
      const displayName = result.mp3Blob ? result.mp3FileName : result.wavFileName;
      const nowIso = new Date().toISOString();
      setExtractedWavBlob(result.wavBlob);
      setExtractedMp3Blob(result.mp3Blob);
      setExtractedWavName(result.wavFileName);
      setExtractedMp3Name(result.mp3FileName);
      setExtractedFileName(displayName);
      updateExtractedObjectUrl(URL.createObjectURL(result.wavBlob));
      setExtractedMeta({
        sourceFileName: targetFile.name,
        wavFileName: result.wavFileName,
        mp3FileName: result.mp3FileName,
        updatedAt: nowIso,
        restored: false,
      });
      await saveVoiceMediaRecord(VOICE_KEYS.extracted, {
        sourceFileName: targetFile.name,
        wavBlob: result.wavBlob,
        mp3Blob: result.mp3Blob || null,
        wavFileName: result.wavFileName,
        mp3FileName: result.mp3FileName,
        displayFileName: displayName,
        sizeBytes: targetFile.size,
        updatedAt: nowIso,
      });
      if (result.mp3Blob) {
        setExtractMessage(`Ready! MP3 (192 kbps) & WAV (16-bit PCM) extracted & cached locally (${result.mp3FileName}). Download MP3 or WAV to keep permanently.`);
      } else {
        setExtractMessage(`WAV audio extracted & cached locally (${result.wavFileName}). ${result.mp3Error || "Tap Download MP3 to retry MP3 encoding."}`);
      }
    } catch (err) {
      setExtractError(err?.message || "Could not extract audio from this media file.");
    } finally {
      setExtractBusy(false);
      setExtractStatusText("");
    }
  }

  function handleExtractFileSelect(e) {
    const file = e.target.files?.[0] || null;
    e.target.value = "";
    if (!file) return;
    if (file.size > 200 * 1024 * 1024) {
      setExtractVideoFile(null);
      setExtractError("Media file exceeds 200 MB browser limit.");
      return;
    }
    setExtractVideoFile(file);
    setExtractError("");
    setExtractMessage("");
    handleExtractAudio(null, file);
  }

  async function downloadExtractedWav() {
    if (!extractedWavBlob) return;
    try {
      const targetName = extractedWavName || buildExtractedFileNames(extractVideoFile?.name || "extracted_audio").wavFileName;
      await exportMediaFile({
        blob: extractedWavBlob,
        fileName: targetName,
        title: targetName,
        apiBase: API,
      });
    } catch (err) {
      setExtractError(err?.message || "Could not export WAV audio.");
    }
  }

  async function downloadExtractedMp3() {
    if (!extractedWavBlob && !extractedMp3Blob) return;
    setExtractError("");
    try {
      let mp3 = extractedMp3Blob;
      if (!mp3 && extractedWavBlob) {
        setMp3EncodeBusy(true);
        setExtractStatusText("Encoding 192 kbps MP3…");
        mp3 = await encodeWavBlobToMp3(extractedWavBlob, status => setExtractStatusText(status));
        setExtractedMp3Blob(mp3);
        if (mp3) {
          saveVoiceMediaRecord(VOICE_KEYS.extracted, {
            sourceFileName: extractVideoFile?.name || extractedMeta?.sourceFileName || "",
            wavBlob: extractedWavBlob,
            mp3Blob: mp3,
            wavFileName: extractedWavName,
            mp3FileName: extractedMp3Name,
            displayFileName: extractedMp3Name || extractedFileName,
            updatedAt: new Date().toISOString(),
          });
        }
      }
      if (!mp3) throw new Error("MP3 audio could not be encoded in this browser session.");
      const targetName = extractedMp3Name || buildExtractedFileNames(extractVideoFile?.name || "extracted_audio").mp3FileName;
      await exportMediaFile({
        blob: mp3,
        fileName: targetName,
        title: targetName,
        apiBase: API,
      });
    } catch (err) {
      setExtractError(err?.message || "Could not export MP3 audio.");
    } finally {
      setMp3EncodeBusy(false);
      setExtractStatusText("");
    }
  }

  function sendExtractedToVoiceClones() {
    const chosenBlob = extractedWavBlob || extractedMp3Blob;
    if (!chosenBlob) return;
    const isWav = chosenBlob === extractedWavBlob;
    const targetName = isWav
      ? (extractedWavName || buildExtractedFileNames(extractVideoFile?.name || "VoiceRef").wavFileName)
      : (extractedMp3Name || buildExtractedFileNames(extractVideoFile?.name || "VoiceRef").mp3FileName);
    const mime = chosenBlob.type || (isWav ? "audio/wav" : "audio/mpeg");
    const refFile = new File([chosenBlob], targetName, { type: mime });
    const cleanTitle = (extractVideoFile?.name || extractedMeta?.sourceFileName || targetName).replace(/\.[^/.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 64);
    const nextVoiceName = (cloneVoiceName && cloneVoiceName !== "My Sanatan Voice") ? cloneVoiceName : (cleanTitle || "Extracted Voice");
    setCloneFile(refFile);
    setCloneVoiceName(nextVoiceName);
    saveVoiceMediaRecord(VOICE_KEYS.sample, {
      fileName: targetName,
      mimeType: mime,
      sizeBytes: chosenBlob.size,
      blob: chosenBlob,
      voiceName: nextVoiceName,
      updatedAt: new Date().toISOString(),
    });
    setCloneError("");
    setCloneMessage(`Loaded "${targetName}" into My Clones reference sample (persisted across reloads)! Download anytime or tap Clone & generate.`);
    document.getElementById("clone-upload-section")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function downloadCloneSampleFile() {
    if (!cloneFile) return;
    try {
      await exportMediaFile({
        blob: cloneFile,
        fileName: cloneFile.name || "voice_sample.wav",
        title: cloneVoiceName || cloneFile.name || "Voice Sample",
        apiBase: API,
      });
    } catch (err) {
      setCloneError(err?.message || "Could not download voice sample.");
    }
  }

  async function clearExtractedAudio() {
    updateExtractedObjectUrl("");
    setExtractedWavBlob(null);
    setExtractedMp3Blob(null);
    setExtractedWavName("");
    setExtractedMp3Name("");
    setExtractedFileName("");
    setExtractedMeta(null);
    setExtractMessage("");
    setExtractError("");
    await deleteVoiceMediaRecord(VOICE_KEYS.extracted);
  }

  async function clearTtsAudio() {
    setAudioUrl("");
    setTtsOutputMeta(null);
    setMessage("");
    await deleteVoiceMediaRecord(VOICE_KEYS.tts);
  }

  async function clearCloneAudio() {
    updateCloneAudioObjectUrl("");
    setCloneAudioBase64("");
    setCloneOutputMeta(null);
    await deleteVoiceMediaRecord(VOICE_KEYS.cloneAudio);
  }

  function buildVoiceFileName(presetId, fallbackPrefix, fallbackSlug, ext = "wav") {
    if (presetId === "hindi_toddler_boy_3_4") {
      return buildDescriptiveFileName({ prefix: "Aarav", title: "ToddlerBoy", ext });
    }
    if (presetId === "hindi_toddler_girl_2") {
      return buildDescriptiveFileName({ prefix: "Ananya", title: "ToddlerGirl", ext });
    }
    return buildDescriptiveFileName({ prefix: fallbackPrefix, title: fallbackSlug, fallback: "Voice", ext });
  }

  function resetVoiceoverSettings() {
    setLanguage("Hindi");
    setAgeCategory("adult_male");
    setGender("Male");
    setVoice("Charon");
    setSelectedCuratedPresetId("");
    setDelivery("documentary");
    setPace("measured");
    setEmotion("warm");
    setAccent("Indian Hindi");
    setCloneSpeed("1.00");
    setCloneExpressiveness("0.78");
    setToddlerArticulation(false);
    setCloneEngine("auto");
    setVoicePreviewUrl("");
    setVoicePreviewName("");
    setMessage("Voice settings reset to defaults.");
  }

  const cloneAudioObjectUrlRef = useRef("");

  function updateCloneAudioObjectUrl(nextUrl) {
    if (cloneAudioObjectUrlRef.current && cloneAudioObjectUrlRef.current.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(cloneAudioObjectUrlRef.current);
      } catch {
        // Ignore revoke errors cleanly.
      }
    }
    cloneAudioObjectUrlRef.current = nextUrl;
    setCloneAudioUrl(nextUrl);
  }

  useEffect(() => {
    return () => {
      if (cloneAudioObjectUrlRef.current && cloneAudioObjectUrlRef.current.startsWith("blob:")) {
        try {
          URL.revokeObjectURL(cloneAudioObjectUrlRef.current);
        } catch {
          // Cleanup on unmount.
        }
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        let saved = Capacitor.isNativePlatform()
          ? await SecureStorage.getItem("sanatan_voice_access_token")
          : localStorage.getItem("sanatan_voice_access_token");
        if (!saved) {
          const legacy = sessionStorage.getItem("sanatan_voice_access_token");
          if (legacy) {
            saved = legacy;
            if (Capacitor.isNativePlatform()) await SecureStorage.setItem("sanatan_voice_access_token", legacy);
            else localStorage.setItem("sanatan_voice_access_token", legacy);
          }
        }
        if (!saved) {
          saved = getStudioAccessToken() || "";
        }
        if (active && saved) {
          setAccessInput(saved);
          setAccessToken(saved);
        }
      } catch {
        if (active) setCloneError("Could not read the saved secure access key. Please enter it once again.");
      } finally {
        if (active) setAccessStorageReady(true);
      }
    })();
    function onTokenUpdated(ev) {
      const next = String(ev?.detail?.token ?? "");
      if (active) {
        setAccessInput(next);
        setAccessToken(next);
      }
    }
    window.addEventListener("sanatan-token-updated", onTokenUpdated);
    return () => {
      active = false;
      window.removeEventListener("sanatan-token-updated", onTokenUpdated);
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!accessStorageReady) return () => { active = false; };
    if (!accessToken) {
      setCloneProfileLoading(false);
      setAccessUnlocked(false);
      return () => { active = false; };
    }
    setCloneProfileLoading(true);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    fetchWithWakeRetry(API + "/api/voiceclone/profiles", {
      headers: { "X-Studio-Access-Token": accessToken },
      signal: controller.signal,
    })
      .then(async response => {
        const data = await safeParseJson(response);
        if (!response.ok) throw new Error(data.detail || "Could not load saved voice profile.");
        if (!active) return;
        setAccessUnlocked(true);
        if (Array.isArray(data.presets) && data.presets.length) {
          setCuratedPresets(data.presets);
        }
        if (data.storage_ready === false) {
          setCloneError("PostgreSQL not connected for permanent custom clones, but curated Hindi Toddler presets remain ready.");
        }
        if (Array.isArray(data.voices) && data.voices.length) {
          setCloneVoices(data.voices);
          if (!cloneVoiceId) {
            setCloneVoiceId(data.voices[0].id);
            setCloneVoiceName(data.voices[0].name || "My Sanatan Voice");
          }
          setCloneMessage(data.voices.length + " saved voice profile(s) ready alongside curated Toddler Hindi voices.");
        } else if (data.storage_ready === true) {
          setCloneMessage("Curated Toddler Hindi voices ready. You can also upload a sample to create your own saved clone.");
        }
      })
      .catch(err => {
        if (active) {
          setAccessUnlocked(false);
          setCloneError(
            err.name === "AbortError"
              ? "Studio server did not respond within 20 seconds. It may still be waking up; please try again."
              : (err.message || "Could not load saved voice profile.")
          );
        }
      })
      .finally(() => {
        clearTimeout(timeout);
        if (active) setCloneProfileLoading(false);
      });

    fetchWithWakeRetry(API + "/api/voiceclone/status", { headers: getVoiceAuthHeaders() })
      .then(async r => (r.ok ? safeParseJson(r) : null))
      .then(info => {
        if (active && info) {
          setCloneStatusInfo(info);
          if (info.sonex_configured) setSonexConfigOpen(false);
        }
      })
      .catch(() => {});

    return () => { active = false; };
  }, [accessToken, accessStorageReady]);

  function applyAgeCategory(catId) {
    setAgeCategory(catId);
    setVoicePreviewUrl("");
    setVoicePreviewName("");
    if (catId === "toddler_boy") {
      const preset = curatedPresets.find(p => p.id === "hindi_toddler_boy_3_4") || CURATED_TODDLER_PRESETS[0];
      setGender("Male");
      setVoice("Puck");
      setDelivery("children");
      setEmotion("joyful");
      setSelectedCuratedPresetId(preset.id);
      setCloneVoiceId(preset.id);
      setCloneVoiceName(preset.name);
      setCloneSpeed(String(preset.default_speed ?? 1.0));
      setCloneExpressiveness(String(preset.default_expressiveness ?? 0.78));
      setToddlerArticulation(Boolean(preset.articulation_mode_default ?? true));
    } else if (catId === "toddler_girl") {
      const preset = curatedPresets.find(p => p.id === "hindi_toddler_girl_2") || CURATED_TODDLER_PRESETS[1];
      setGender("Female");
      setVoice("Leda");
      setDelivery("children");
      setEmotion("warm");
      setSelectedCuratedPresetId(preset.id);
      setCloneVoiceId(preset.id);
      setCloneVoiceName(preset.name);
      setCloneSpeed(String(preset.default_speed ?? 0.94));
      setCloneExpressiveness(String(preset.default_expressiveness ?? 0.86));
      setToddlerArticulation(Boolean(preset.articulation_mode_default ?? true));
    } else if (catId === "adult_female") {
      setGender("Female");
      setVoice("Gacrux");
      setDelivery("documentary");
      setSelectedCuratedPresetId("");
      setToddlerArticulation(false);
      setCloneSpeed("1.00");
    } else if (catId === "adult_male") {
      setGender("Male");
      setVoice("Charon");
      setDelivery("documentary");
      setSelectedCuratedPresetId("");
      setToddlerArticulation(false);
      setCloneSpeed("1.00");
    } else if (catId === "custom") {
      setSelectedCuratedPresetId("");
      setToddlerArticulation(false);
      if (cloneVoices.length) {
        setCloneVoiceId(cloneVoices[0].id);
        setCloneVoiceName(cloneVoices[0].name || "My Sanatan Voice");
      }
    } else {
      setSelectedCuratedPresetId("");
    }
  }

  async function unlockVoiceStudio() {
    const value = accessInput.trim();
    if (!value) return;
    try {
      if (Capacitor.isNativePlatform()) await SecureStorage.setItem("sanatan_voice_access_token", value);
      else localStorage.setItem("sanatan_voice_access_token", value);
      sessionStorage.removeItem("sanatan_voice_access_token");
      setCloneError("");
      setCloneMessage("");
      setCloneProfileLoading(true);
      setAccessToken(value);
    } catch {
      setCloneError("Secure storage could not save the key. Please try again.");
    }
  }

  async function deleteSelectedClone() {
    if (!cloneVoiceId || cloneDeleteBusy) return;
    const selected = cloneVoices.find(item => item.id === cloneVoiceId);
    if (!selected) return;
    if (!window.confirm(`“${selected.name}” ko Sonex account aur Studio dono se permanently delete kar dein? Isse undo nahi kiya ja sakta.`)) return;
    setCloneDeleteBusy(true);
    setCloneError("");
    setCloneMessage("");
    try {
      const response = await fetchWithWakeRetry(API + `/api/voiceclone/profiles/${encodeURIComponent(cloneVoiceId)}`, {
        method: "DELETE",
        headers: getVoiceAuthHeaders(),
      });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(data.detail || "Could not delete saved voice.");
      const remaining = cloneVoices.filter(item => item.id !== cloneVoiceId);
      setCloneVoices(remaining);
      setCloneVoiceId(remaining[0]?.id || "");
      setCloneVoiceName(remaining[0]?.name || "My Sanatan Voice");
      setCloneFile(null);
      setCloneMessage(data.message || "Voice permanently deleted from Sonex and removed from Studio.");
    } catch (err) {
      setCloneError(err.message || "Could not delete saved voice.");
    } finally {
      setCloneDeleteBusy(false);
    }
  }

  function getVoiceAuthHeaders(extraSonexKey = sonexSessionKey) {
    const token = accessToken || getStudioAccessToken() || "";
    const headers = {};
    if (token) headers["X-Studio-Access-Token"] = token;
    if (extraSonexKey) headers["X-Sonex-Api-Key"] = extraSonexKey;
    return headers;
  }

  async function refreshCloneStatus(extraSonexKey = sonexSessionKey) {
    try {
      const r = await fetchWithWakeRetry(API + "/api/voiceclone/status", {
        headers: getVoiceAuthHeaders(extraSonexKey),
      });
      if (r.ok) {
        const info = await safeParseJson(r);
        if (info) {
          setCloneStatusInfo(info);
          if (info.sonex_configured) setSonexConfigOpen(false);
        }
      }
    } catch {
      // ignore silent status failure
    }
  }

  async function saveSonexApiKey(clearKey = false) {
    const nextVal = clearKey ? "" : sonexKeyInput.trim();
    if (!clearKey && !nextVal) return;
    setSonexKeyBusy(true);
    setSonexKeyNote("");
    setCloneError("");
    try {
      if (nextVal) {
        localStorage.setItem("sanatan_sonex_api_key", nextVal);
      } else {
        localStorage.removeItem("sanatan_sonex_api_key");
      }
      setSonexSessionKey(nextVal);
      if (accessUnlocked || accessToken || getStudioAccessToken()) {
        const resp = await fetchWithWakeRetry(API + "/api/voiceclone/sonex-key", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getVoiceAuthHeaders(nextVal) },
          body: JSON.stringify({ sonex_api_key: nextVal }),
        });
        const data = await safeParseJson(resp);
        if (resp.ok) {
          setSonexKeyNote(data.message || (nextVal ? "Sonex API key saved." : "Sonex key cleared."));
        }
      } else {
        setSonexKeyNote(nextVal ? "Saved Sonex API key locally for this browser session." : "Cleared saved Sonex API key.");
      }
      setSonexKeyInput("");
      await refreshCloneStatus(nextVal);
    } catch (err) {
      setCloneError(err?.message || "Could not save Sonex API key.");
    } finally {
      setSonexKeyBusy(false);
    }
  }

  async function enhanceNarrationWithGemini() {
    if (!cloneText.trim() || narrationEnhanceBusy) return;
    setNarrationEnhanceBusy(true);
    setNarrationEnhanceNote("");
    setCloneError("");
    try {
      const response = await fetchWithWakeRetry(API + "/api/voiceclone/enhance-narration", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getVoiceAuthHeaders() },
        body: JSON.stringify({
          text: cloneText,
          character_name: cloneVoiceName || "Expressive Hindi Character",
          age_category: ageCategory,
          voice_id: cloneVoiceId || selectedCuratedPresetId,
          toddler_articulation: toddlerArticulation,
          existing_pronunciation_rules: clonePronunciationRules,
          language,
        }),
      });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(data.detail || "Could not enhance narration with Gemini.");
      if (data.enhanced_text) {
        setUndoClear({
          field: "cloneText",
          label: "Enhanced with Gemini — original text kept for Undo.",
          value: cloneText,
        });
        setCloneText(data.enhanced_text);
        setPronunciationPreview(null);
      }
      if (Array.isArray(data.suggested_rules) && data.suggested_rules.length) {
        setClonePronunciationRules(curr => {
          const existingLines = String(curr || "").split(/\r?\n/);
          const seenWritten = new Set(
            existingLines
              .map(line => line.trim())
              .filter(line => line && !line.startsWith("#") && line.includes("=>"))
              .map(line => line.slice(0, line.indexOf("=>")).trim())
          );
          const additions = data.suggested_rules.filter(rule => {
            const pos = rule.indexOf("=>");
            if (pos <= 0) return false;
            const written = rule.slice(0, pos).trim();
            if (!written || seenWritten.has(written)) return false;
            seenWritten.add(written);
            return true;
          });
          if (!additions.length) return curr;
          const cleanCurr = String(curr || "").trimEnd();
          return cleanCurr ? `${cleanCurr}\n${additions.join("\n")}` : additions.join("\n");
        });
      }
      setNarrationEnhanceNote(
        `Enhanced for "${data.character_label || cloneVoiceName || "Character"}"`
        + (data.delivery_notes ? ` · ${data.delivery_notes}` : "")
        + (Array.isArray(data.suggested_rules) && data.suggested_rules.length ? ` (+${data.suggested_rules.length} pronunciation cue(s))` : "")
      );
    } catch (err) {
      setCloneError(err?.message || "Gemini narration enhancement failed.");
    } finally {
      setNarrationEnhanceBusy(false);
    }
  }

  async function previewPronunciation() {
    if (!cloneText.trim()) return;
    setPronunciationPreviewBusy(true);
    setCloneError("");
    setPronunciationPreview(null);
    try {
      const response = await fetchWithWakeRetry(API + "/api/voiceclone/pronunciation-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getVoiceAuthHeaders() },
        body: JSON.stringify({
          text: cloneText,
          pronunciation_rules: clonePronunciationRules,
          preset_id: selectedCuratedPresetId || (curatedPresets.some(p => p.id === cloneVoiceId) ? cloneVoiceId : ""),
          toddler_articulation: toddlerArticulation,
        }),
      });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(data.detail || "Could not preview pronunciation rules.");
      setPronunciationPreview(data);
    } catch (err) {
      setCloneError(err.message || "Could not preview pronunciation rules.");
    } finally {
      setPronunciationPreviewBusy(false);
    }
  }

  async function generateClone() {
    const activeCloneId = cloneVoiceId || selectedCuratedPresetId;
    if (!cloneText.trim() || !cloneConsent || (!activeCloneId && !cloneFile)) return;
    setCloneBusy(true);
    setCloneError("");
    setCloneMessage("");
    updateCloneAudioObjectUrl("");
    setCloneAudioBase64("");
    try {
      let voiceId = activeCloneId || "custom_upload";
      let uploadForDirectSpeech = null;
      const isCuratedSelected = curatedPresets.some(p => p.id === voiceId);

      // If uploading a custom audio file while targeting zero-shot HF Space/API, pass directly or clone via Sonex.
      if (cloneFile) {
        if (cloneEngine === "hf_space" || cloneEngine === "api_url") {
          uploadForDirectSpeech = cloneFile;
          voiceId = "custom_upload";
        } else {
          const cloneBody = new FormData();
          cloneBody.append("reference_audio", cloneFile);
          cloneBody.append("name", cloneVoiceName.trim() || "My Sanatan Voice");
          cloneBody.append("consent", "true");
          const cloneResponse = await fetchWithWakeRetry(API + "/api/voiceclone/clone", {
            method: "POST",
            headers: getVoiceAuthHeaders(),
            body: cloneBody,
          });
          const cloneData = await safeParseJson(cloneResponse);
          if (!cloneResponse.ok) throw new Error(cloneData.detail || "Voice clone creation failed.");
          voiceId = cloneData.voice?.id;
          if (!voiceId) throw new Error("Voice provider did not return a voice ID.");
          const newVoice = {
            id: voiceId,
            name: cloneData.voice.name || cloneVoiceName.trim() || "My Sanatan Voice",
            age_category: "custom",
            created_at: cloneData.voice.created_at || new Date().toISOString(),
            sample_name: cloneData.voice.sample_name || cloneFile.name || "",
          };
          setCloneVoices(current => [...current.filter(item => item.id !== voiceId), newVoice]);
          setCloneVoiceId(voiceId);
          setCloneVoiceName(newVoice.name);
          setCloneFile(null);
          deleteVoiceMediaRecord(VOICE_KEYS.sample);
          setCloneMessage("New voice profile saved to Studio KV (`voiceclone:profiles`). Generating narration…");
        }
      }

      const speechBody = new FormData();
      speechBody.append("voice_id", isCuratedSelected ? voiceId : voiceId);
      speechBody.append("text", cloneText.trim());
      speechBody.append("speed", cloneSpeed);
      speechBody.append("expressiveness", cloneExpressiveness);
      speechBody.append("toddler_articulation", toddlerArticulation ? "true" : "false");
      speechBody.append("engine", cloneEngine);
      speechBody.append("pronunciation_rules", clonePronunciationRules);
      if (uploadForDirectSpeech) {
        speechBody.append("reference_audio", uploadForDirectSpeech);
      }

      const speechResponse = await fetchWithWakeRetry(API + "/api/voiceclone/speech", {
        method: "POST",
        headers: getVoiceAuthHeaders(),
        body: speechBody,
      });
      const speechData = await safeParseJson(speechResponse);
      if (!speechResponse.ok) throw new Error(speechData.detail || "Cloned voice narration failed.");
      if (!speechData.audio_data) throw new Error("Voice provider returned no audio data.");

      const mimeType = speechData.mime_type || "audio/wav";
      const audioBlob = base64ToBlob(speechData.audio_data, mimeType);
      const ext = mimeType.includes("mpeg") ? "mp3" : mimeType.includes("ogg") ? "ogg" : "wav";
      const targetFileName = buildVoiceFileName(
        voiceId,
        "VoiceClone",
        cloneVoiceName || cloneText.slice(0, 48) || "Narration",
        ext,
      );
      const nowIso = new Date().toISOString();
      const providerLabel = speechData.provider || "Voice Clone Studio";
      setCloneAudioBase64(speechData.audio_data);
      setCloneAudioMime(mimeType);
      updateCloneAudioObjectUrl(URL.createObjectURL(audioBlob));
      setCloneOutputMeta({
        fileName: targetFileName,
        provider: providerLabel,
        voiceName: cloneVoiceName || voiceId,
        updatedAt: nowIso,
        restored: false,
      });
      await saveVoiceMediaRecord(VOICE_KEYS.cloneAudio, {
        audioBase64: speechData.audio_data,
        mimeType,
        fileName: targetFileName,
        voiceId,
        voiceName: cloneVoiceName || voiceId,
        provider: providerLabel,
        textSnippet: cloneText.trim().slice(0, 80),
        updatedAt: nowIso,
      });
      setCloneMessage(
        `Narration ready via ${providerLabel} (cached locally across reloads). Download now to keep permanently! `
        + (speechData.toddler_articulation ? "Toddler Articulation & natural breath pauses applied without pitch-shift distortion. " : "")
        + (speechData.pronunciation_rules_applied ? `${speechData.pronunciation_rules_applied} pronunciation rule(s) applied.` : "")
      );
    } catch (e) {
      setCloneError(e.message || "Could not generate cloned voice.");
    } finally {
      setCloneBusy(false);
    }
  }

  async function downloadClone() {
    if (!cloneAudioBase64) return;
    try {
      const extension = cloneAudioMime.includes("mpeg") ? "mp3" : cloneAudioMime.includes("ogg") ? "ogg" : "wav";
      const activePreset = cloneVoiceId || selectedCuratedPresetId;
      const fileName = cloneOutputMeta?.fileName || buildVoiceFileName(
        activePreset,
        "VoiceClone",
        cloneVoiceName || cloneText.slice(0, 48) || "Narration",
        extension
      );
      await exportMediaFile({
        dataUrl: `data:${cloneAudioMime};base64,${cloneAudioBase64}`,
        fileName,
        title: cloneVoiceName || "My cloned voice narration",
        apiBase: API,
      });
      setCloneError("");
    } catch (err) {
      setCloneError(`Could not save narration: ${err.message || "Please try again."}`);
    }
  }

  async function previewSelectedVoice() {
    if (voicePreviewBusy) return;
    setVoicePreviewBusy(true);
    setError("");
    setMessage("");
    try {
      const samples = {
        Hindi: selectedCuratedPresetId
          ? "अरे मम्मी, देखो वो चाँद कितना बड़ा है! क्या कान्हा जी भी घर में ऐसे ही खेलते थे?"
          : "नमस्कार। आप सुन रहे हैं सनातन का रहस्य। आइए, आज एक दिव्य और ज्ञानवर्धक विषय को समझते हैं।",
        English: "Welcome to Sanatan Decoded. Let us explore a timeless story with clarity, warmth and understanding.",
        Hinglish: "Namaskar. Aaj hum Sanatan parampara ke ek rochak aur gyaanvardhak vishay ko samjhenge.",
      };
      const response = await fetchWithWakeRetry(API + "/api/voiceover/gemini", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: samples[language] || samples.Hindi,
          language,
          voice,
          delivery_style: delivery,
          pace,
          emotion,
          accent,
          preset_id: selectedCuratedPresetId,
          speed: Number(cloneSpeed),
          expressiveness: Number(cloneExpressiveness),
          toddler_articulation: toddlerArticulation,
        }),
      });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(data.detail || "Could not preview this voice.");
      if (!data.audio_data) throw new Error("Voice preview returned no audio.");
      setVoicePreviewUrl("data:" + (data.mime_type || "audio/wav") + ";base64," + data.audio_data);
      setVoicePreviewName(selectedCuratedPresetId ? data.voice || selectedCuratedPresetId : voice);
    } catch (e) {
      setError(e.message || "Could not preview selected voice.");
    } finally {
      setVoicePreviewBusy(false);
    }
  }

  async function generate() {
    if (!textValue.trim()) return;
    setBusy(true);
    setError("");
    setMessage("");
    setAudioUrl("");
    try {
      const response = await fetchWithWakeRetry(API + "/api/voiceover/gemini", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: textValue,
          language,
          voice,
          delivery_style: delivery,
          pace,
          emotion,
          accent,
          preset_id: selectedCuratedPresetId,
          speed: Number(cloneSpeed),
          expressiveness: Number(cloneExpressiveness),
          toddler_articulation: toddlerArticulation,
        }),
      });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(data.detail || "Voice generation failed.");
      const dataUrl = "data:" + (data.mime_type || "audio/wav") + ";base64," + data.audio_data;
      const targetFileName = buildVoiceFileName(
        selectedCuratedPresetId,
        "Voiceover",
        `${voice}_${textValue.slice(0, 32) || language}`,
        "wav",
      );
      const nowIso = new Date().toISOString();
      const providerLabel = data.provider || "Gemini TTS";
      const resolvedVoice = selectedCuratedPresetId ? data.voice || selectedCuratedPresetId : voice;
      setAudioUrl(dataUrl);
      setTtsOutputMeta({
        fileName: targetFileName,
        provider: providerLabel,
        voiceName: resolvedVoice,
        updatedAt: nowIso,
        restored: false,
      });
      await saveVoiceMediaRecord(VOICE_KEYS.tts, {
        dataUrl,
        mimeType: data.mime_type || "audio/wav",
        fileName: targetFileName,
        voiceName: resolvedVoice,
        provider: providerLabel,
        textSnippet: textValue.trim().slice(0, 80),
        updatedAt: nowIso,
      });
      setMessage(`Voice-over ready via ${providerLabel} (cached locally across reloads). Download WAV to keep permanently.`);
    } catch (e) {
      setError(e.message || "Could not generate audio.");
    } finally {
      setBusy(false);
    }
  }

  async function downloadVoicePreview() {
    if (!voicePreviewUrl) return;
    try {
      await exportMediaFile({
        dataUrl: voicePreviewUrl,
        fileName: buildVoiceFileName(selectedCuratedPresetId, "Preview", voicePreviewName || voice, "wav"),
        title: `${voicePreviewName || voice} sample`,
        apiBase: API,
      });
    } catch (err) {
      setError(err?.message || "Could not download preview sample.");
    }
  }

  async function download() {
    if (!audioUrl) return;
    try {
      await exportMediaFile({
        dataUrl: audioUrl,
        fileName: ttsOutputMeta?.fileName || buildVoiceFileName(
          selectedCuratedPresetId,
          "Voiceover",
          `${voice}_${textValue.slice(0, 32) || language}`,
          "wav"
        ),
        title: "Sanatan AI Voiceover",
        apiBase: API,
      });
    } catch (err) {
      setError(err?.message || "Could not download voice-over audio.");
    }
  }

  const filteredGeminiVoices = voices.filter(([name]) => {
    if (ageCategory === "adult_male" || ageCategory === "toddler_boy") return MALE_VOICE_NAMES.includes(name);
    if (ageCategory === "adult_female" || ageCategory === "toddler_girl") return FEMALE_VOICE_NAMES.includes(name);
    return true;
  });

  const filteredCloneOptions = [
    ...(ageCategory === "all" || ageCategory === "toddler_boy" || ageCategory === "toddler_girl"
      ? curatedPresets
        .filter(p => ageCategory === "all" || p.age_category === ageCategory)
        .map(p => ({ ...p, isCurated: true }))
      : []),
    ...(ageCategory === "all" || ageCategory === "custom"
      ? cloneVoices.map(v => ({ ...v, age_category: "custom", isCurated: false }))
      : []),
  ];

  const isSelectedCurated = curatedPresets.some(p => p.id === (cloneVoiceId || selectedCuratedPresetId));

  const videoAudioExtractorCard = (
    <div id="video-audio-extractor" className="clone-setup" style={{ marginTop: initialSection === "extract-audio" ? "0" : "14px", marginBottom: initialSection === "extract-audio" ? "18px" : "0" }}>
      <div className="voice-section-title"><Film size={17} /><strong>03 · Extract Audio from Video / Audio (MP3 &amp; WAV)</strong></div>
      <p className="clone-intro">
        Select any video or audio file right on your device to decode instant 16-bit PCM WAV + 192 kbps MP3 with timestamped filenames and playback preview.
      </p>
      <label className="field-label">VIDEO OR AUDIO FILE (.MP4, .MOV, .MKV, .WEBM, .MP3, .WAV, .M4A)</label>
      <div className={`extract-upload-dropzone ${extractBusy ? "busy" : ""}`}>
        <input
          type="file"
          accept="video/*,audio/*,.mp4,.mov,.mkv,.webm,.avi,.mp3,.wav,.m4a,.aac,.ogg"
          className="extract-upload-overlay-input"
          onClick={e => { e.currentTarget.value = ""; }}
          onChange={handleExtractFileSelect}
          disabled={extractBusy}
          aria-label="Upload Video or Audio File"
        />
        <div className="extract-upload-visual">
          <span className="primary-btn extract-upload-pill">
            {extractBusy ? <LoaderCircle className="spin" size={15} /> : <Upload size={15} />}
            {extractBusy ? "Extracting…" : "Upload File"}
          </span>
          <div className="extract-upload-meta">
            <strong>{extractVideoFile ? extractVideoFile.name : "Tap Upload File to open browser file picker"}</strong>
            <span>
              {extractVideoFile
                ? `${(extractVideoFile.size / (1024 * 1024)).toFixed(2)} MB selected · Tap again to switch file`
                : "Supports MP4, MOV, MKV, WebM, AVI, MP3, WAV, M4A, AAC, OGG"}
            </span>
          </div>
        </div>
      </div>

      {extractVideoFile && (
        <button
          type="button"
          className="secondary-btn voice-generate"
          onClick={() => handleExtractAudio()}
          disabled={extractBusy}
          style={{ marginTop: "8px" }}
        >
          {extractBusy ? <LoaderCircle className="spin" size={16} /> : <AudioLines size={16} />}{" "}
          {extractBusy ? (extractStatusText || "Extracting audio…") : "Re-Extract MP3 & WAV"}
        </button>
      )}

      {extractBusy && extractStatusText && (
        <div className="notice" role="status"><LoaderCircle className="spin" size={14} /> {extractStatusText}</div>
      )}

      {extractedUrl && (
        <div className="audio-result">
          <div className="song-label-row" style={{ flexWrap: "wrap", gap: "6px" }}>
            <strong>{extractedFileName || "Extracted audio preview"}</strong>
            <span style={{ fontSize: "11px", color: "#9c9489" }}>
              {extractedWavBlob ? `WAV ${(extractedWavBlob.size / (1024 * 1024)).toFixed(2)} MB` : ""}
              {extractedMp3Blob ? ` · MP3 ${(extractedMp3Blob.size / (1024 * 1024)).toFixed(2)} MB` : ""}
              {extractedMeta?.restored ? " · Restored from local cache" : " · Cached locally"}
            </span>
          </div>
          <audio controls src={extractedUrl} preload="metadata" />
          <div className="settings-actions">
            <button
              type="button"
              className="primary-btn"
              onClick={downloadExtractedMp3}
              disabled={extractBusy || mp3EncodeBusy}
            >
              {mp3EncodeBusy ? <LoaderCircle className="spin" size={14} /> : <Download size={14} />}
              {mp3EncodeBusy ? "Encoding MP3…" : "Download MP3"}
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={downloadExtractedWav}
              disabled={!extractedWavBlob || extractBusy}
            >
              <Download size={14} /> Download WAV
            </button>
            <button type="button" className="secondary-btn" onClick={sendExtractedToVoiceClones}>
              <Send size={14} /> Send to Voice Clones
            </button>
            <button type="button" className="song-clear-btn" onClick={clearExtractedAudio} disabled={extractBusy}>
              <X size={12} /> Clear
            </button>
          </div>
        </div>
      )}
      {extractMessage && <div className="notice">{extractMessage}</div>}
      {extractError && <div className="notice">{extractError}</div>}
    </div>
  );

  return (
    <section className="content voice-studio">
      <div className="page-heading">
        <div className="voice-heading-copy">
          <div className="eyebrow"><span /> AUDIO PRODUCTION WORKSPACE</div>
          <h1>Your words.<br /><em>Your voice-over.</em></h1>
          <p>
            Choose Adult Male, Adult Female, natural Hindi Toddler Boy (3–4 yrs), Toddler Baby Girl (2 yrs), or My Clones
            with formant-safe zero-shot cloning, expressive rhythm, and Hindi articulation controls.
          </p>
          <div className="voice-divine-caption"><span>ॐ</span> DIVINE VOICE STUDIO <i /></div>
        </div>
      </div>

      <div className="voice-divine-gallery" aria-label="Divine portraits of Mahadev and Maa Durga">
        <figure className="voice-deity-card mahadev-card">
          <img src="https://commons.wikimedia.org/wiki/Special:FilePath/LORD_SHIVAY.jpg?width=1100" alt="Mahadev Shiva portrait" loading="eager" />
          <div className="voice-deity-overlay" />
          <figcaption><span>ॐ नमः शिवाय</span><strong>महादेव</strong></figcaption>
          <i className="voice-card-aura" />
        </figure>
        <figure className="voice-deity-card durga-card">
          <img src="https://commons.wikimedia.org/wiki/Special:FilePath/Durga_IDOL.jpg?width=1100" alt="Maa Durga portrait" loading="eager" />
          <div className="voice-deity-overlay" />
          <figcaption><span>जय माता दी</span><strong>माँ दुर्गा</strong></figcaption>
          <i className="voice-card-aura" />
        </figure>
      </div>

      <div className="voice-status-row">
        <div>
          <AudioLines size={20} />
          <div>
            <strong>{cloneStatusInfo?.provider || "Gemini TTS + Hindi Zero-Shot Voice Cloning"}</strong>
            <span>
              Curated Toddler Hindi Presets (Aarav 3–4 yrs · Ananya 2 yrs), Sonex Labs Pāṇini &amp; HF ZeroGPU IndicF5/Qwen3/Chatterbox ready.
            </span>
          </div>
        </div>
        <span className="voice-free-label">FORMANT-SAFE HINDI</span>
      </div>

      {initialSection === "extract-audio" && videoAudioExtractorCard}

      <div className="voice-layout">
        <div className="form-panel">
          <div className="voice-section-title"><Volume2 size={17} /><strong>01 · Create narration</strong></div>

          <label className="field-label">AGE / VOICE CATEGORY FILTER</label>
          <div className="voice-gender-buttons" style={{ flexWrap: "wrap", gap: "8px", marginBottom: "14px" }}>
            {VOICE_AGE_CATEGORIES.map(cat => (
              <button
                key={cat.id}
                type="button"
                className={ageCategory === cat.id ? "gender-choice active" : "gender-choice"}
                onClick={() => applyAgeCategory(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <div className="song-label-row" style={{ marginBottom: "6px" }}>
            <label className="field-label" style={{ margin: 0 }}>YOUR SCRIPT / DIALOGUE</label>
            <div className="song-label-actions">
              <button
                type="button"
                className="song-clear-btn"
                disabled={!textValue.trim()}
                onClick={() => {
                  setUndoClear({ field: "script", value: textValue });
                  setTextValue("");
                  setAudioUrl("");
                  setMessage("");
                  setError("");
                }}
              >
                <X size={12} /> Clear Text
              </button>
              <button
                type="button"
                className="song-clear-btn"
                onClick={resetVoiceoverSettings}
                title="Reset speed, expressiveness, voice & filters to defaults"
              >
                <RotateCcw size={12} /> Reset Settings
              </button>
            </div>
          </div>
          {undoClear?.field === "script" && (
            <div className="undo-toast" role="status">
              <span>Script cleared.</span>
              <button type="button" className="text-copy-btn" onClick={() => { setTextValue(undoClear.value); setUndoClear(null); }}>
                Undo
              </button>
            </div>
          )}
          <textarea
            className="text-input voice-textarea"
            value={textValue}
            onChange={e => { setTextValue(e.target.value); if (undoClear?.field === "script") setUndoClear(null); }}
            placeholder="अपना हिंदी संवाद या narration यहाँ लिखें या paste करें…"
            maxLength={24000}
          />
          <div className="voice-meta">
            <span>{textValue.length.toLocaleString()} / 24,000 characters</span>
            <button
              className="text-clear-btn"
              type="button"
              onClick={() => {
                setUndoClear({ field: "script", value: textValue });
                setTextValue("");
                setAudioUrl("");
                setMessage("");
                setError("");
              }}
              disabled={!textValue}
            >
              <Trash2 size={13} /> Clear full text
            </button>
          </div>

          {(ageCategory === "toddler_boy" || ageCategory === "toddler_girl") && (
            <div className="clone-disabled" style={{ marginBottom: "12px" }}>
              <Sparkles size={19} />
              <div>
                <strong>{selectedCuratedPresetId === "hindi_toddler_girl_2" ? "Ananya / Ladli — 2 yrs Baby Girl" : "Aarav / Bal Gopal — 3–4 yrs Boy"}</strong>
                <span>Curated natural Hindi toddler persona selected. No robotic pitch-shifting is applied.</span>
              </div>
            </div>
          )}

          <div className="two-fields">
            <div>
              <label className="field-label">LANGUAGE</label>
              <select className="text-input" value={language} onChange={e => setLanguage(e.target.value)}>
                <option>Hindi</option>
                <option>English</option>
                <option>Hinglish</option>
              </select>
            </div>
            <div>
              <label className="field-label">CURATED / GEMINI VOICE</label>
              <select
                className="text-input"
                value={selectedCuratedPresetId || voice}
                onChange={e => {
                  const val = e.target.value;
                  const curated = curatedPresets.find(p => p.id === val);
                  if (curated) {
                    setSelectedCuratedPresetId(curated.id);
                    setCloneVoiceId(curated.id);
                    setCloneVoiceName(curated.name);
                  } else {
                    setSelectedCuratedPresetId("");
                    setVoice(val);
                  }
                  setVoicePreviewUrl("");
                  setVoicePreviewName("");
                }}
              >
                <optgroup label="Curated Hindi Toddler Presets">
                  {curatedPresets.map(p => (
                    <option key={p.id} value={p.id}>{p.name} ({p.age_label})</option>
                  ))}
                </optgroup>
                <optgroup label={`Gemini Voices (${ageCategory.replace("_", " ")})`}>
                  {filteredGeminiVoices.map(([name, desc]) => (
                    <option key={name} value={name}>{name} · {desc}</option>
                  ))}
                </optgroup>
              </select>
            </div>
          </div>

          <div className="two-fields" style={{ marginTop: "8px" }}>
            <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <span>SPEED ({Number(cloneSpeed).toFixed(2)}x · 0.80x–1.20x)</span>
              <input
                type="range"
                min="0.80"
                max="1.20"
                step="0.05"
                value={cloneSpeed}
                onChange={e => setCloneSpeed(Number(e.target.value).toFixed(2))}
              />
            </label>
            <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <span>EXPRESSIVENESS ({Number(cloneExpressiveness).toFixed(2)})</span>
              <input
                type="range"
                min="0.00"
                max="1.00"
                step="0.05"
                value={cloneExpressiveness}
                onChange={e => setCloneExpressiveness(Number(e.target.value).toFixed(2))}
              />
            </label>
          </div>

          <label className="clone-consent" style={{ marginTop: "6px", marginBottom: "10px" }}>
            <input
              type="checkbox"
              checked={toddlerArticulation}
              onChange={e => setToddlerArticulation(e.target.checked)}
            />
            Toddler Articulation Mode (adds natural breath pauses "..." &amp; soft Hindi consonants e.g. अरे -&gt; अले, घर -&gt; घल without pitch shifting)
          </label>

          <div className="voice-preview-actions">
            <button className="secondary-btn voice-preview-btn" type="button" onClick={previewSelectedVoice} disabled={voicePreviewBusy}>
              {voicePreviewBusy ? <LoaderCircle className="spin" size={15} /> : <Play size={15} />}{" "}
              {voicePreviewBusy ? "Creating preview…" : "Preview selected voice"}
            </button>
            <span>Short sample · Uses Gemini quota</span>
          </div>
          {voicePreviewUrl && (
            <div className="voice-preview-player">
              <strong>{voicePreviewName} · Voice sample</strong>
              <audio controls src={voicePreviewUrl} preload="metadata" />
              <div className="settings-actions" style={{ marginTop: "6px" }}>
                <button type="button" className="secondary-btn" onClick={downloadVoicePreview}>
                  <Download size={14} /> Download Sample WAV
                </button>
              </div>
            </div>
          )}

          <div className="two-fields">
            <div>
              <label className="field-label">NARRATION STYLE</label>
              <select className="text-input" value={delivery} onChange={e => setDelivery(e.target.value)}>
                <option value="documentary">Premium documentary</option>
                <option value="devotional">Devotional / saintly</option>
                <option value="storytelling">Emotional storytelling</option>
                <option value="cinematic">Cinematic deep narration</option>
                <option value="conversational">Natural conversational</option>
                <option value="news">News presenter</option>
                <option value="explainer">Energetic explainer</option>
                <option value="suspense">Suspense / mystery</option>
                <option value="soothing">Soft and soothing</option>
                <option value="children">Friendly children’s story</option>
                <option value="trailer">Powerful trailer voice</option>
              </select>
            </div>
            <div>
              <label className="field-label">SPEAKING PACE</label>
              <select className="text-input" value={pace} onChange={e => setPace(e.target.value)}>
                <option value="slow">Slow and clear</option>
                <option value="measured">Measured with pauses</option>
                <option value="conversational">Natural conversation</option>
                <option value="brisk">Brisk and lively</option>
              </select>
            </div>
          </div>

          <div className="two-fields">
            <div>
              <label className="field-label">EMOTION / EXPRESSION</label>
              <select className="text-input" value={emotion} onChange={e => setEmotion(e.target.value)}>
                <option value="warm">Warm and human</option>
                <option value="devotional">Devotional reverence</option>
                <option value="serious">Serious and authoritative</option>
                <option value="joyful">Joyful and uplifting</option>
                <option value="dramatic">Dramatic and intense</option>
                <option value="gentle">Gentle and soothing</option>
                <option value="neutral">Neutral and balanced</option>
              </select>
            </div>
            <div>
              <label className="field-label">HINDI PRONUNCIATION</label>
              <select className="text-input" value={accent} onChange={e => setAccent(e.target.value)}>
                <option>Indian Hindi</option>
                <option>Neutral Hindi</option>
              </select>
            </div>
          </div>

          <button className="primary-btn voice-generate" type="button" onClick={generate} disabled={busy || !textValue.trim()}>
            {busy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />}{" "}
            {busy ? "Generating voice…" : "Generate voice-over"}
          </button>

          {audioUrl && (
            <div className="audio-result">
              <div className="song-label-row" style={{ flexWrap: "wrap", gap: "6px" }}>
                <strong>{ttsOutputMeta?.fileName || "Voice-over preview"}</strong>
                <span style={{ fontSize: "11px", color: "#9c9489" }}>
                  {ttsOutputMeta?.provider || "Gemini TTS"}
                  {ttsOutputMeta?.voiceName ? ` · ${ttsOutputMeta.voiceName}` : ""}
                  {ttsOutputMeta?.restored ? " · Restored from local cache" : " · Cached locally"}
                </span>
              </div>
              <audio controls src={audioUrl} />
              <div className="settings-actions">
                <button type="button" className="secondary-btn" onClick={download}><Download size={15} /> Download WAV</button>
                <button type="button" className="song-clear-btn" onClick={clearTtsAudio}><X size={12} /> Clear</button>
              </div>
            </div>
          )}
          {message && <div className="notice">{message}</div>}
          {error && <div className="notice">{error}</div>}
        </div>

        <div className="voice-side">
          <div className="clone-setup">
            <div className="voice-section-title"><Mic2 size={17} /><strong>02 · Zero-Shot Hindi Voice Clone &amp; Toddler Presets</strong></div>
            <label className="field-label">PRIVATE STUDIO ACCESS KEY</label>
            <input
              className="text-input"
              type="password"
              autoComplete="current-password"
              value={accessInput}
              onChange={e => setAccessInput(e.target.value)}
              placeholder="Paste the key you set in Render"
            />
            <button className="secondary-btn" type="button" onClick={unlockVoiceStudio} disabled={!accessInput.trim() || cloneProfileLoading}>
              Unlock voice cloning
            </button>
            {accessUnlocked && <div className="notice">Voice cloning access verified for this session.</div>}

            <div className="two-fields" style={{ marginTop: "10px" }}>
              <div>
                <label className="field-label">FILTER PRESETS BY AGE</label>
                <select className="text-input" value={ageCategory} onChange={e => applyAgeCategory(e.target.value)}>
                  {VOICE_AGE_CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                </select>
              </div>
              <div>
                <label className="field-label">CLONING ENGINE</label>
                <select className="text-input" value={cloneEngine} onChange={e => setCloneEngine(e.target.value)}>
                  <option value="auto">Auto Best (HF ZeroGPU Space / API -&gt; Sonex -&gt; Expressive)</option>
                  <option value="hf_space">HF ZeroGPU (IndicF5 / Qwen3-TTS / Chatterbox)</option>
                  <option value="api_url">Dedicated Clone GPU API (VOICE_CLONE_API_URL)</option>
                  <option value="sonex">Sonex Labs Pāṇini</option>
                </select>
              </div>
            </div>

            <div className="song-label-row" style={{ marginTop: "8px", marginBottom: "8px", padding: "9px 11px", borderRadius: "9px", border: "1px solid #353028", background: "#12110f" }}>
              <div style={{ display: "grid", gap: "2px", minWidth: 0 }}>
                <strong style={{ fontSize: "11px", color: cloneStatusInfo?.sonex_configured ? "#7ed8a6" : "#f7c56e" }}>
                  {cloneStatusInfo?.sonex_configured
                    ? `Sonex API Key Connected (${cloneStatusInfo.sonex_masked || "active"}${cloneStatusInfo.sonex_source ? ` · ${cloneStatusInfo.sonex_source}` : ""})`
                    : "Sonex API Key Not Set (Optional for Sonex Custom Cloning)"}
                </strong>
                <span style={{ fontSize: "9px", color: "#9c9489" }}>
                  {cloneStatusInfo?.sonex_configured
                    ? "Custom audio sample cloning via Sonex Labs Pāṇini is enabled."
                    : "Run `npx wrangler secret put SONEX_API_KEY` (or Cloudflare Dashboard -> Variables and Secrets) or enter key below:"}
                </span>
              </div>
              <button
                type="button"
                className="text-copy-btn"
                onClick={() => setSonexConfigOpen(v => !v)}
              >
                {sonexConfigOpen ? "Hide Key" : cloneStatusInfo?.sonex_configured ? "Update Key" : "Configure Sonex Key"}
              </button>
            </div>
            {sonexConfigOpen && (
              <div style={{ marginBottom: "10px", padding: "10px", borderRadius: "9px", border: "1px solid #3c3428", background: "#0e0d0b", display: "grid", gap: "8px" }}>
                <input
                  className="text-input"
                  type="password"
                  style={{ marginBottom: 0 }}
                  value={sonexKeyInput}
                  onChange={e => setSonexKeyInput(e.target.value)}
                  placeholder="Paste Sonex API Key (saved to Worker KV + browser)"
                />
                <div className="settings-actions">
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => saveSonexApiKey(false)}
                    disabled={!sonexKeyInput.trim() || sonexKeyBusy}
                  >
                    {sonexKeyBusy ? "Saving…" : "Save Sonex API Key"}
                  </button>
                  {(cloneStatusInfo?.sonex_configured || sonexSessionKey) && (
                    <button
                      type="button"
                      className="text-copy-btn"
                      onClick={() => saveSonexApiKey(true)}
                      disabled={sonexKeyBusy}
                    >
                      Clear Override
                    </button>
                  )}
                </div>
                {sonexKeyNote && <small className="song-field-hint">{sonexKeyNote}</small>}
              </div>
            )}

            <label className="field-label">SAVED CLONES &amp; CURATED TODDLER VOICES</label>
            {filteredCloneOptions.length > 0 ? (
              <select
                className="text-input"
                value={cloneVoiceId}
                onChange={e => {
                  const chosen = filteredCloneOptions.find(item => item.id === e.target.value);
                  setCloneVoiceId(e.target.value);
                  if (chosen) {
                    setCloneVoiceName(chosen.name);
                    if (chosen.isCurated) {
                      setSelectedCuratedPresetId(chosen.id);
                      setCloneSpeed(String(chosen.default_speed ?? 1.0));
                      setCloneExpressiveness(String(chosen.default_expressiveness ?? 0.78));
                      setToddlerArticulation(Boolean(chosen.articulation_mode_default ?? true));
                    } else {
                      setSelectedCuratedPresetId("");
                    }
                  }
                  setCloneFile(null);
                }}
              >
                {filteredCloneOptions.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.isCurated ? `★ ${item.name}` : `Clone: ${item.name}`}
                  </option>
                ))}
              </select>
            ) : (
              <p className="clone-intro">Is filter mein koi saved custom clone nahi hai. Upar se All/Toddler chunein ya niche upload karein.</p>
            )}

            {cloneVoices.some(item => item.id === cloneVoiceId) && (() => {
              const activeSavedClone = cloneVoices.find(item => item.id === cloneVoiceId);
              return (
                <div style={{ display: "grid", gap: "6px", marginTop: "6px" }}>
                  <small className="song-field-hint">
                    Saved in Studio KV (`voiceclone:profiles`) · ID: `{activeSavedClone.id}`
                    {activeSavedClone.sample_name ? ` · Sample: ${activeSavedClone.sample_name}` : ""}
                    {activeSavedClone.created_at ? ` · ${new Date(activeSavedClone.created_at).toLocaleDateString()}` : ""}
                  </small>
                  <button
                    className="secondary-btn"
                    type="button"
                    onClick={deleteSelectedClone}
                    disabled={cloneDeleteBusy || cloneBusy || cloneProfileLoading}
                  >
                    {cloneDeleteBusy ? <LoaderCircle className="spin" size={15} /> : <Trash2 size={15} />}{" "}
                    {cloneDeleteBusy ? "Deleting…" : "Delete selected saved clone"}
                  </button>
                </div>
              );
            })()}

            <label id="clone-upload-section" className="field-label" style={{ marginTop: "10px" }}>UPLOAD CUSTOM VOICE OR VIDEO SAMPLE (OPTIONAL)</label>
            <input
              className="text-input"
              type="text"
              maxLength="80"
              value={cloneVoiceName}
              onChange={e => setCloneVoiceName(e.target.value)}
              placeholder="Voice naam, jaise Aarav Kid Voice ya Narrator"
            />
            <div className="extract-upload-dropzone" style={{ marginBottom: "8px" }}>
              <input
                type="file"
                accept="audio/*,video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.mkv,.avi,.wav,.mp3,.ogg,.m4a"
                className="extract-upload-overlay-input"
                onClick={e => { e.currentTarget.value = ""; }}
                onChange={e => {
                  const file = e.target.files?.[0] || null;
                  e.target.value = "";
                  if (!file) return;
                  const isVideo = Boolean(/\.(mp4|webm|mov|mkv|avi|m4v)$/i.test(file.name) || (file.type || "").startsWith("video/"));
                  const maxBytes = isVideo ? 60 * 1024 * 1024 : 20 * 1024 * 1024;
                  if (file.size > maxBytes) {
                    setCloneFile(null);
                    setCloneError(`Sample is larger than ${isVideo ? 60 : 20} MB. Please choose a smaller file.`);
                    return;
                  }
                  setCloneFile(file);
                  setCloneError("");
                  saveVoiceMediaRecord(VOICE_KEYS.sample, {
                    fileName: file.name,
                    mimeType: file.type || "audio/wav",
                    sizeBytes: file.size,
                    blob: file,
                    voiceName: cloneVoiceName,
                    updatedAt: new Date().toISOString(),
                  });
                }}
                aria-label="Upload custom voice or video sample"
              />
              <div className="extract-upload-visual">
                <span className="secondary-btn extract-upload-pill">
                  <Upload size={14} /> Upload Sample File
                </span>
                <div className="extract-upload-meta">
                  <strong>{cloneFile ? cloneFile.name : "Tap to choose WAV, MP3, M4A, or MP4 sample"}</strong>
                  <span>{cloneFile ? `${(cloneFile.size / (1024 * 1024)).toFixed(2)} MB selected · Tap again to switch` : "Max 20 MB audio or 60 MB video"}</span>
                </div>
              </div>
            </div>
            {cloneFile && (
              <div className="undo-toast" role="status" style={{ flexWrap: "wrap", gap: "8px" }}>
                <span>Queued sample: {cloneFile.name} ({(cloneFile.size / (1024 * 1024)).toFixed(2)} MB · cached locally)</span>
                <div className="song-label-actions">
                  <button type="button" className="text-copy-btn" onClick={downloadCloneSampleFile}>
                    <Download size={12} /> Download Sample
                  </button>
                  <button
                    type="button"
                    className="song-clear-btn"
                    onClick={() => {
                      setCloneFile(null);
                      deleteVoiceMediaRecord(VOICE_KEYS.sample);
                    }}
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}
            <p className="clone-intro">
              WAV / MP3 / M4A / OGG (max 20 MB) or MP4 / WebM video (max 60 MB — backend auto-extracts 24kHz mono WAV).
            </p>
            {cloneProfileLoading && (
              <div className="clone-disabled">
                <LoaderCircle className="spin" size={19} />
                <div><strong>Checking saved voice profiles…</strong><span>Loading curated presets and clones.</span></div>
              </div>
            )}

            <div className="song-label-row" style={{ marginTop: "10px", marginBottom: "6px", flexWrap: "wrap", gap: "8px" }}>
              <label className="field-label" style={{ margin: 0 }}>
                NARRATION TO SPEAK {cloneVoiceName ? `· ${cloneVoiceName}` : ""}
              </label>
              <div className="song-label-actions">
                <button
                  type="button"
                  className="text-copy-btn"
                  disabled={(!accessUnlocked && !getStudioAccessToken()) || !cloneText.trim() || narrationEnhanceBusy}
                  onClick={enhanceNarrationWithGemini}
                  title={`Polish Hindi spelling, punctuation & character delivery for ${cloneVoiceName || ageCategory}`}
                >
                  {narrationEnhanceBusy ? <LoaderCircle className="spin" size={12} /> : <WandSparkles size={12} />}
                  {narrationEnhanceBusy ? "Enhancing…" : "Enhance with Gemini (Character)"}
                </button>
                <button
                  type="button"
                  className="song-clear-btn"
                  disabled={!cloneText.trim()}
                  onClick={() => {
                    setUndoClear({ field: "cloneText", label: "Narration cleared.", value: cloneText });
                    setCloneText("");
                    setNarrationEnhanceNote("");
                    setPronunciationPreview(null);
                    updateCloneAudioObjectUrl("");
                    setCloneAudioBase64("");
                    setCloneMessage("");
                    setCloneError("");
                  }}
                >
                  <X size={12} /> Clear
                </button>
              </div>
            </div>
            {narrationEnhanceNote && (
              <div className="undo-toast" role="status">
                <span>{narrationEnhanceNote}</span>
              </div>
            )}
            {undoClear?.field === "cloneText" && (
              <div className="undo-toast" role="status">
                <span>{undoClear.label || "Narration cleared."}</span>
                <button type="button" className="text-copy-btn" onClick={() => { setCloneText(undoClear.value); setUndoClear(null); setNarrationEnhanceNote(""); }}>
                  Undo
                </button>
              </div>
            )}
            <textarea
              className="text-input clone-narration-textarea"
              rows="5"
              maxLength={5000}
              value={cloneText}
              onChange={e => { setCloneText(e.target.value); if (undoClear?.field === "cloneText") setUndoClear(null); }}
              placeholder="अपना हिंदी संवाद यहाँ लिखें (जैसे: अरे मम्मी, आज घर में कान्हा जी की कहानी सुनेंगे!)…"
            />
            <div className="clone-text-tools">
              <span>{cloneText.length.toLocaleString()} characters</span>
              <button
                className="text-clear-btn"
                type="button"
                onClick={() => {
                  setUndoClear({ field: "cloneText", value: cloneText });
                  setCloneText("");
                  setPronunciationPreview(null);
                  updateCloneAudioObjectUrl("");
                  setCloneAudioBase64("");
                  setCloneMessage("");
                  setCloneError("");
                }}
                disabled={!cloneText}
              >
                <Trash2 size={13} /> Clear full text
              </button>
            </div>

            <div className="pronunciation-helper">
              <div className="song-label-row" style={{ marginBottom: "6px" }}>
                <label className="field-label" style={{ margin: 0 }}>HINDI PRONUNCIATION &amp; TODDLER ARTICULATION FIXER</label>
                <button
                  type="button"
                  className="song-clear-btn"
                  disabled={!clonePronunciationRules.trim()}
                  onClick={() => {
                    setUndoClear({ field: "rules", value: clonePronunciationRules });
                    setClonePronunciationRules("");
                    setPronunciationPreview(null);
                  }}
                >
                  <X size={12} /> Clear
                </button>
              </div>
              {undoClear?.field === "rules" && (
                <div className="undo-toast" role="status">
                  <span>Rules cleared.</span>
                  <button type="button" className="text-copy-btn" onClick={() => { setClonePronunciationRules(undoClear.value); setUndoClear(null); }}>
                    Undo
                  </button>
                </div>
              )}
              <textarea
                className="text-input"
                rows="3"
                value={clonePronunciationRules}
                onChange={e => { setClonePronunciationRules(e.target.value); if (undoClear?.field === "rules") setUndoClear(null); }}
                placeholder={"महादेव => महा देव\nकालभैरव => काल भैरव\n# हर लाइन में: सही लिखा शब्द => बोलने का रूप"}
              />
              <button
                className="secondary-btn pronunciation-preview-btn"
                type="button"
                onClick={previewPronunciation}
                disabled={!accessUnlocked || !cloneText.trim() || pronunciationPreviewBusy}
              >
                {pronunciationPreviewBusy ? <LoaderCircle className="spin" size={15} /> : <AudioLines size={15} />}{" "}
                {pronunciationPreviewBusy ? "Checking rules…" : "Preview text & toddler pauses (free)"}
              </button>
              {pronunciationPreview && (
                <div className="pronunciation-preview-result" role="status">
                  <div className="preview-result-heading">
                    <strong>Processed speech text</strong>
                    <span>
                      {pronunciationPreview.rules_applied} rule(s)
                      {pronunciationPreview.toddler_articulation_applied ? " · Toddler mode ON" : ""}
                    </span>
                  </div>
                  <p>{pronunciationPreview.preview_text}</p>
                </div>
              )}
            </div>

            <label className="clone-consent">
              <input type="checkbox" checked={cloneConsent} onChange={e => setCloneConsent(e.target.checked)} />
              {isSelectedCurated
                ? "I confirm authorization to generate speech using this curated synthetic/licensed Studio preset."
                : "I confirm this is my own voice recording or I have explicit permission to clone this voice."}
            </label>

            <button
              className="primary-btn voice-generate"
              type="button"
              onClick={generateClone}
              disabled={!accessUnlocked || cloneBusy || cloneProfileLoading || !cloneText.trim() || !cloneConsent || (!cloneVoiceId && !selectedCuratedPresetId && !cloneFile)}
            >
              {cloneBusy ? <LoaderCircle className="spin" size={16} /> : <Mic2 size={16} />}{" "}
              {cloneBusy ? "Generating natural Hindi speech…" : cloneFile ? "Clone & generate narration" : "Generate in selected voice"}
            </button>

            {cloneAudioUrl && (
              <div className="audio-result">
                <div className="song-label-row" style={{ flexWrap: "wrap", gap: "6px" }}>
                  <strong>{cloneOutputMeta?.fileName || "Generated voice preview"}</strong>
                  <span style={{ fontSize: "11px", color: "#9c9489" }}>
                    {cloneOutputMeta?.provider || "Voice Clone Studio"}
                    {cloneOutputMeta?.voiceName ? ` · ${cloneOutputMeta.voiceName}` : ""}
                    {cloneOutputMeta?.restored ? " · Restored from local cache" : " · Cached locally"}
                  </span>
                </div>
                <audio controls src={cloneAudioUrl} />
                <div className="settings-actions">
                  <button className="secondary-btn" type="button" onClick={downloadClone}>
                    <Download size={15} /> Save / Share narration
                  </button>
                  <button className="song-clear-btn" type="button" onClick={clearCloneAudio}>
                    <X size={12} /> Clear
                  </button>
                </div>
              </div>
            )}
            {cloneMessage && <div className="notice">{cloneMessage}</div>}
            {cloneError && <div className="notice">{cloneError}</div>}
          </div>

          {initialSection !== "extract-audio" && videoAudioExtractorCard}

          <div className="note-card">
            <ShieldCheck size={17} />
            <div>
              <strong>Zero-distortion natural synthesis</strong>
              <p>
                Toddler voices rely on age-matched prosody, breath pauses, and natural zero-shot cloning (IndicF5 / Qwen3-TTS /
                Chatterbox / Sonex Pāṇini) without metallic pitch-shifting artifacts.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
