import { useEffect, useRef, useState } from "react";
import { AudioLines, BookmarkPlus, Download, History, LoaderCircle, Music2, RefreshCw, RotateCcw, ShieldCheck, Sparkles, Trash2, X } from "lucide-react";
import {
  buildDescriptiveFileName,
  exportMediaFile,
  formatApiError,
  safeParseJson,
  studioFetch,
  studioFetchBlobUrl,
} from "./studioApi.js";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

const DEFAULT_ENGINES = [
  { id: "acestep-v15", label: "ACE-Step Melodic Bhajan (Hindi & Sanskrit Native Singing)", reachable: true, supports_vocals: true },
  { id: "acestep-v1", label: "ACE-Step v1 (Classical Singing + Cover Reference)", reachable: true, supports_vocals: true },
  { id: "diffrhythm", label: "DiffRhythm 2 (Full-Arrangement Vocals)", reachable: true, supports_vocals: true },
];

const DURATION_OPTIONS = [
  { value: "auto", label: "Auto (Fit Lyrics Length · min 0:35)" },
  { value: 30, label: "0:30 minutes" },
  { value: 35, label: "0:35 (Quick Test)" },
  { value: 40, label: "0:40 (Quick Test)" },
  { value: 45, label: "0:45 minutes" },
  { value: 60, label: "1:00 minute" },
  { value: 90, label: "1:30 minutes" },
  { value: 120, label: "2:00 minutes" },
  { value: 180, label: "3:00 minutes" },
  { value: 300, label: "5:00 minutes" },
  { value: 600, label: "10:00 (Full Chalisa)" },
];

const VOCAL_DIRECTION_OPTIONS = [
  { value: "male", label: "Male Bhajan (Indian Classical Baritone)" },
  { value: "female", label: "Female Bhajan (Sweet Devotional Sur)" },
  { value: "Group devotional chorus", label: "Kirtan Chorus (Temple Group Singing)" },
  { value: "Chanting with devotional chorus", label: "Deep Chanting (Meditative Vedic Mantra)" },
  { value: "duet", label: "Indian Duet - Male & Female Jugalbandi" },
  { value: "Instrumental only", label: "Instrumental only" },
];

const BUILTIN_REF_PRESETS = [
  { id: "preset:male", name: "Male Bhajan (Indian Classical Baritone)", category: "male" },
  { id: "preset:female", name: "Female Bhajan (Sweet Devotional Sur)", category: "female" },
  { id: "preset:chorus", name: "Kirtan Chorus (Temple Group Singing)", category: "chorus" },
  { id: "preset:chant", name: "Deep Chanting (Meditative Vedic Mantra)", category: "chant" },
  { id: "preset:duet", name: "Kirtan Duet Pair", category: "duet" },
];

const SANATAN_PRESETS = [
  {
    id: "hanuman-chalisa",
    label: "Hanuman Chalisa / Veer Ras",
    title: "Shri Hanuman Chalisa",
    caption: "Powerful heroic Veer Ras Hanuman Chalisa recitation with resonant temple dhol, shankh, manjira, harmonium, and uplifting devotional bhajan ambiance.",
    vocal_style: "male",
    music_style: "Traditional temple bhajan with harmonium and tabla",
    language: "hi",
    duration_seconds: "auto",
    engine: "acestep-v15",
    sampleLyrics: "[Doha]\nश्रीगुरु चरन सरोज रज, निज मनु मुकुरु सुधारि।\nबरनउँ रघुबर बिमल जसु, जो दायकु फल चारि॥\n\n[Chaupai]\nजय हनुमान ज्ञान गुन सागर।\nजय कपीस तिहुँ लोक उजागर॥",
  },
  {
    id: "shiv-tandav",
    label: "Shiv Tandav / Damru",
    title: "Shiv Tandav Stotram",
    caption: "Fierce cosmic Shiv Tandav rhythm with thunderous damru, deep temple dhol, shankh blasts, orchestral strings, and commanding Sanskrit vocal.",
    vocal_style: "male",
    music_style: "Shiva tandav inspired powerful percussion",
    language: "sa",
    duration_seconds: 180,
    engine: "acestep-v15",
    sampleLyrics: "[Stotra 1]\nजटाटवीगलज्जलप्रवाहपावितस्थले\nगलेऽवलम्ब्य लम्बितां भुजङ्गतुङ्गमालिकाम्।\nडमड्डमड्डमड्डमन्निनादवड्डमर्वयं\nचकार चण्डताण्डवं तनोतु नः शिवः शिवम्॥",
  },
  {
    id: "krishna-bansuri",
    label: "Krishna Bansuri",
    title: "Vrindavan Krishna Bansuri",
    caption: "Serene Vrindavan evening meditation led by expressive bamboo bansuri flute, shimmering tanpura drone, gentle santoor, and soft tabla.",
    vocal_style: "Instrumental only",
    music_style: "Soft meditation with bansuri and tanpura",
    language: "hi",
    duration_seconds: 180,
    engine: "acestep-v15",
    sampleLyrics: "[Instrumental]",
  },
  {
    id: "temple-aarti",
    label: "Temple Aarti",
    title: "Sandhya Maha Aarti",
    caption: "Joyful evening Sanatan temple aarti with brass ghanti bells, rhythmic manjira cymbals, dholak, harmonium, and warm congregational chorus.",
    vocal_style: "Group devotional chorus",
    music_style: "Traditional temple bhajan with harmonium and tabla",
    language: "hi",
    duration_seconds: 180,
    engine: "acestep-v15",
    sampleLyrics: "[Mukhda]\nओम जय जगदीश हरे, स्वामी जय जगदीश हरे।\nभक्त जनों के संकट, क्षण में दूर करे॥",
  },
  {
    id: "vedic-mantra",
    label: "Vedic Mantra Ambient",
    title: "Vedic Shanti Mantra",
    caption: "Deep sacred Vedic chanting over warm tanpura resonance, Himalayan singing bowls, soft temple acoustics, and calm meditative pace.",
    vocal_style: "Chanting with devotional chorus",
    music_style: "Chanting with devotional chorus",
    language: "sa",
    duration_seconds: 120,
    engine: "acestep-v15",
    sampleLyrics: "[Mantra]\nॐ असतो मा सद्गमय।\nतमसो मा ज्योतिर्गमय।\nमृत्योर्मा अमृतं गमय।\nॐ शान्तिः शान्तिः शान्तिः॥",
  },
];

const PRESET_TITLES_SET = new Set(SANATAN_PRESETS.map(item => item.title.trim()));

const QUICK_SONG_TEST_PRESETS = [
  {
    id: "hindi-bhajan-yaman",
    label: "1. Hindi Bhajan (Melodic Raaga Yaman — Male/Female Sur Test)",
    title: "Man Mandir Mein Jyoti Jagao",
    language: "hi",
    duration_seconds: 35,
    vocal_style: "male",
    music_style: "Indian classical devotional bhajan",
    caption:
      "melodic Hindustani classical bhajan singing, Raaga Yaman, soulful harmonium, soft tabla, tanpura drone, expressive Hindi devotional vocals, sustained sur, clear pronunciation",
    lyrics:
      "[chorus]\nमन मंदिर में ज्योति जगाओ\nप्रेम भाव से प्रभु गुण गाओ\n\n[verse]\nनिर्मल धारा बहती जाए\nभव सागर से पार लगाओ\n[outro]",
  },
  {
    id: "sanskrit-stotram-visarga",
    label: "2. Sanskrit Stotram (Visarga & Conjunct Diction Test)",
    title: "Namo Devadevaya Stotram",
    language: "sa",
    duration_seconds: 35,
    vocal_style: "male",
    music_style: "Chanting with devotional chorus",
    caption:
      "traditional Sanskrit stotram chanting in melodic Indian classical raga, deep resonant temple bells, tanpura, bansuri, clear Sanskrit pronunciation, sustained sur, no spoken narration",
    lyrics:
      "[chorus]\nनमो देवदेवाय शान्ताय नित्यम्\nप्रसन्नस्वरूपाय दिव्याय सत्यम्\n\n[verse]\nज्ञानप्रकाशं हृदि संनिधत्ते\nसदा भक्तचित्तं शिवं संतनोति\n[outro]",
  },
  {
    id: "energetic-aarti-kirtan",
    label: "3. Energetic Aarti / Kirtan (Chorus & Rhythm Test)",
    title: "Jai Jai Mangalkari Deva Aarti",
    language: "hi",
    duration_seconds: 40,
    vocal_style: "Group devotional chorus",
    music_style: "Folk devotional with dholak and manjira",
    caption:
      "uplifting traditional Indian temple aarti, rhythmic dholak, manjire, harmonium, energetic devotional group chorus singing, bright festive melody, clear Hindi vocals",
    lyrics:
      "[chorus]\nजय जय मंगलकारी देवा\nकरते हैं हम निशदिन सेवा\n\n[verse]\nदीप जले मन आँगन सारे\nकृपा दृष्टि सदा बरसाएँ\n[outro]",
  },
  {
    id: "peaceful-flute-alap",
    label: "4. Peaceful Flute & Alap Meditation (Soft Vocal & Bansuri Test)",
    title: "Bhor Bhayi Morning Meditation",
    language: "hi",
    duration_seconds: 35,
    vocal_style: "female",
    music_style: "Soft meditation with bansuri and tanpura",
    caption:
      "serene Indian classical morning bhajan, Raaga Bhairavi, expressive bansuri flute, soft tanpura, gentle tabla, meditative soulful singing, clear Hindi diction",
    lyrics:
      "[intro]\nओम शान्ति शान्ति शान्ति\n\n[verse]\nभोर भई जब अंबर जागे\nप्रभु चरणों में प्रीति लागे\n[outro]",
  },
];

function formatFromMime(mimeType, fallback = "mp3") {
  if (mimeType === "audio/wav" || mimeType === "audio/x-wav") return "wav";
  if (mimeType === "audio/flac" || mimeType === "audio/x-flac") return "flac";
  if (mimeType === "audio/mpeg" || mimeType === "audio/mp3") return "mp3";
  if (mimeType === "audio/ogg") return "ogg";
  return fallback;
}

function fileSlug(value, fallback = "sanatan-bhajan") {
  return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 64) || fallback;
}

function fileStamp() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}-${String(d.getMinutes()).padStart(2, "0")}-${String(d.getSeconds()).padStart(2, "0")}`;
}

function formatDurationLabel(seconds) {
  const sec = Number(seconds) || 0;
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

const initial = {
  title: "",
  caption: "",
  lyrics: "",
  duration_seconds: "auto",
  language: "hi",
  engine: "acestep-v15",
  model: "acestep-v15",
  vocal_style: "male",
  music_style: "Indian classical devotional bhajan",
  ref_audio_preset: "",
  ref_audio_url: "",
  ref_audio_data: "",
  ref_audio_name: "",
  audio_format: "mp3",
};

export default function SongsStudio() {
  const [form, setForm] = useState(initial);
  const [activePresetId, setActivePresetId] = useState("");
  const [quickTestPresetId, setQuickTestPresetId] = useState("");
  const [builtinVoices, setBuiltinVoices] = useState(BUILTIN_REF_PRESETS);
  const [savedVoices, setSavedVoices] = useState([]);
  const [saveVoiceName, setSaveVoiceName] = useState("");
  const [saveVoiceCategory, setSaveVoiceCategory] = useState("male");
  const [voiceBankBusy, setVoiceBankBusy] = useState(false);
  const [voiceBankMessage, setVoiceBankMessage] = useState("");
  const [savedPreviewUrl, setSavedPreviewUrl] = useState("");
  const savedPreviewRef = useRef("");
  const [provider, setProvider] = useState({
    checking: true,
    configured: false,
    reachable: false,
    engines: DEFAULT_ENGINES,
    models: [],
    default_model: "acestep-v15",
    message: "Checking music engines…",
  });
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [audioUrl, setAudioUrl] = useState("");
  const [resultFormat, setResultFormat] = useState("mp3");
  const [tracks, setTracks] = useState([]);
  const [undoClear, setUndoClear] = useState(null);
  const pollRef = useRef(false);
  const tracksRef = useRef([]);

  function resetSongFields() {
    setActivePresetId("");
    setQuickTestPresetId("");
    setForm(current => ({
      ...initial,
      engine: provider?.default_model || initial.engine,
      model: provider?.default_model || initial.model,
    }));
    setUndoClear(null);
    setError("");
  }

  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  async function checkProvider() {
    setProvider(current => ({ ...current, checking: true }));
    try {
      const response = await studioFetch(API + "/api/songs/status");
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(formatApiError(data, "Could not check music engine."));
      const engines = Array.isArray(data.engines) && data.engines.length ? data.engines : DEFAULT_ENGINES;
      setProvider({ ...data, engines, checking: false });
      setForm(current => {
        const ids = engines.map(item => item.id);
        const nextEngine = ids.includes(current.engine)
          ? current.engine
          : (data.default_model && ids.includes(data.default_model) ? data.default_model : ids[0]);
        return { ...current, engine: nextEngine, model: nextEngine };
      });
    } catch (e) {
      setProvider(current => ({
        ...current,
        checking: false,
        message: current.reachable
          ? "Temporary status-check failure; the last successful connection is retained and the Studio will retry automatically."
          : (e.message || "Music engine status unavailable."),
      }));
    }
  }

  async function loadVoicePresets() {
    try {
      const response = await studioFetch(API + "/api/songs/voice-presets");
      if (!response.ok) return;
      const data = await safeParseJson(response);
      if (Array.isArray(data.builtin) && data.builtin.length) {
        setBuiltinVoices(data.builtin);
      }
      if (Array.isArray(data.saved)) {
        setSavedVoices(data.saved);
      }
    } catch {
      // Keep built-in fallback list silently when offline or booting.
    }
  }

  useEffect(() => {
    checkProvider();
    loadVoicePresets();
    const retry = window.setInterval(() => {
      if (document.visibilityState === "visible") checkProvider();
    }, 20000);
    const onVisible = () => {
      if (document.visibilityState === "visible") checkProvider();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(retry);
      document.removeEventListener("visibilitychange", onVisible);
      pollRef.current = false;
      if (savedPreviewRef.current && savedPreviewRef.current.startsWith("blob:")) {
        URL.revokeObjectURL(savedPreviewRef.current);
      }
      for (const item of tracksRef.current) {
        if (item?.audioUrl && item.audioUrl.startsWith("blob:")) {
          URL.revokeObjectURL(item.audioUrl);
        }
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (savedPreviewRef.current && savedPreviewRef.current.startsWith("blob:")) {
      URL.revokeObjectURL(savedPreviewRef.current);
      savedPreviewRef.current = "";
    }
    setSavedPreviewUrl("");

    const selectedSaved = savedVoices.find(item => item.id === form.ref_audio_preset);
    if (!selectedSaved) return () => { active = false; };

    studioFetchBlobUrl(API + "/api/songs/voice-presets/" + encodeURIComponent(selectedSaved.id) + "/audio")
      .then(({ url }) => {
        if (!active) {
          URL.revokeObjectURL(url);
          return;
        }
        savedPreviewRef.current = url;
        setSavedPreviewUrl(url);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [form.ref_audio_preset, savedVoices]);

  function applyQuickTestPreset(presetId) {
    setQuickTestPresetId(presetId);
    const chosen = QUICK_SONG_TEST_PRESETS.find(item => item.id === presetId);
    if (!chosen) return;
    setActivePresetId("");
    setUndoClear(null);
    setForm(current => ({
      ...current,
      title: chosen.title,
      caption: chosen.caption,
      lyrics: chosen.lyrics,
      language: chosen.language,
      duration_seconds: chosen.duration_seconds,
      vocal_style: chosen.vocal_style,
      music_style: chosen.music_style,
    }));
    setError("");
  }

  function applyPreset(preset) {
    setQuickTestPresetId("");
    setActivePresetId(preset.id);
    setForm(current => {
      const currentTitleTrimmed = current.title.trim();
      const shouldFillTitle = !currentTitleTrimmed || PRESET_TITLES_SET.has(currentTitleTrimmed);
      return {
        ...current,
        title: shouldFillTitle ? preset.title : current.title,
        caption: preset.caption,
        vocal_style: preset.vocal_style,
        music_style: preset.music_style,
        language: preset.language,
        duration_seconds: preset.duration_seconds,
        engine: preset.engine,
        model: preset.engine,
      };
    });
    setError("");
  }

  function applyPresetLyricsTemplate() {
    const preset = SANATAN_PRESETS.find(item => item.id === activePresetId);
    if (!preset?.sampleLyrics) return;
    setForm(current => ({ ...current, lyrics: preset.sampleLyrics }));
    setError("");
  }

  function handleRefAudioFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 8_000_000) {
      setError("Reference singer audio file must be 8 MB or smaller.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUri = typeof reader.result === "string" ? reader.result : "";
      if (!dataUri.startsWith("data:audio/")) {
        setError("Please choose a valid MP3, WAV, OGG, or M4A audio file.");
        return;
      }
      const cleanDefaultName = file.name.replace(/\.[^/.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 64);
      setSaveVoiceName(currentName => currentName || cleanDefaultName || "Indian Bhajan Singer");
      if (["male", "female", "duet"].includes(form.vocal_style)) {
        setSaveVoiceCategory(form.vocal_style);
      }
      setVoiceBankMessage("");
      setForm(current => ({
        ...current,
        ref_audio_preset: "upload",
        ref_audio_data: dataUri,
        ref_audio_name: file.name,
      }));
      setError("");
    };
    reader.readAsDataURL(file);
  }

  async function saveVoicePresetToBank() {
    if (!form.ref_audio_data) {
      setError("Upload an audio clip first before saving.");
      return;
    }
    const cleanName = saveVoiceName.trim();
    if (!cleanName) {
      setError("Enter a name for this saved singer voice (e.g. Awadhi Kirtan Male 1).");
      return;
    }
    setVoiceBankBusy(true);
    setError("");
    setVoiceBankMessage("");
    try {
      const response = await studioFetch(API + "/api/songs/voice-presets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: cleanName,
          category: saveVoiceCategory,
          audio_base64: form.ref_audio_data,
          filename: form.ref_audio_name || "singer.mp3",
        }),
      });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(formatApiError(data, "Could not save singer voice preset."));
      if (Array.isArray(data.saved)) setSavedVoices(data.saved);
      if (Array.isArray(data.builtin) && data.builtin.length) setBuiltinVoices(data.builtin);
      if (data.preset?.id) {
        setForm(current => ({
          ...current,
          ref_audio_preset: data.preset.id,
          vocal_style: data.preset.category || current.vocal_style,
          ref_audio_data: "",
          ref_audio_name: "",
        }));
        setSaveVoiceName("");
        setVoiceBankMessage(`Saved "${data.preset.name}" to dropdown.`);
      }
    } catch (e) {
      setError(e.message || "Could not save singer voice preset.");
    } finally {
      setVoiceBankBusy(false);
    }
  }

  async function deleteSavedVoicePreset(presetId) {
    if (!presetId || voiceBankBusy) return;
    setVoiceBankBusy(true);
    setError("");
    setVoiceBankMessage("");
    try {
      const response = await studioFetch(API + "/api/songs/voice-presets/" + encodeURIComponent(presetId), {
        method: "DELETE",
      });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(formatApiError(data, "Could not delete saved voice preset."));
      if (Array.isArray(data.saved)) setSavedVoices(data.saved);
      setForm(current => ({
        ...current,
        ref_audio_preset: current.ref_audio_preset === presetId ? "" : current.ref_audio_preset,
      }));
      setVoiceBankMessage("Removed saved voice preset.");
    } catch (e) {
      setError(e.message || "Could not delete saved voice preset.");
    } finally {
      setVoiceBankBusy(false);
    }
  }

  async function generate(event) {
    event.preventDefault();
    if (!form.lyrics.trim()) { setError("Please add your bhajan lyrics first."); return; }
    if (form.ref_audio_preset === "upload" && !form.ref_audio_data) {
      setError("Please upload a reference singer audio file or choose another option.");
      return;
    }
    if (form.ref_audio_preset === "custom" && !/^https?:\/\//i.test(form.ref_audio_url.trim())) {
      setError("Please enter a valid http(s) audio URL for your reference singer.");
      return;
    }
    setBusy(true); setError(""); setJob(null); setAudioUrl(""); setResultFormat(form.audio_format || "mp3"); pollRef.current = true;
    try {
      const vocalOption = VOCAL_DIRECTION_OPTIONS.find(item => item.value === form.vocal_style);
      const vocalSummary = vocalOption ? vocalOption.label : form.vocal_style;
      const trimmedStyle = form.caption.trim();
      const fullCaption = trimmedStyle || `${vocalSummary}, ${form.music_style}`;
      const resolvedRefAudio = form.ref_audio_preset === "custom"
        ? form.ref_audio_url.trim()
        : form.ref_audio_preset === "upload"
          ? form.ref_audio_data
          : form.ref_audio_preset;
      const resolvedDurationPayload = form.duration_seconds === "auto"
        ? "auto"
        : Number(form.duration_seconds);
      const response = await studioFetch(API + "/api/songs/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: form.title.trim() || null,
          lyrics: form.lyrics,
          language: form.language,
          engine: form.engine,
          model: form.engine,
          vocal_direction: form.vocal_style,
          vocal_style: form.vocal_style,
          music_style: form.music_style,
          ref_audio: resolvedRefAudio || null,
          audio_format: form.audio_format,
          caption: fullCaption,
          duration_seconds: resolvedDurationPayload,
        }),
      });
      const data = await safeParseJson(response);
      if (!response.ok) throw new Error(formatApiError(data, "Song generation could not start."));
      setJob(data);
      let attempts = 0;
      let transientErrors = 0;
      const MAX_POLL_RETRIES = 4;
      while (pollRef.current && attempts < 450) {
        await new Promise(resolve => window.setTimeout(resolve, 2000));
        if (!pollRef.current) break;
        let statusResponse;
        try {
          statusResponse = await studioFetch(API + "/api/songs/jobs/" + encodeURIComponent(data.job_id));
        } catch (netErr) {
          transientErrors += 1;
          if (transientErrors > MAX_POLL_RETRIES) {
            throw new Error(netErr?.message || "Lost connection while polling song status.");
          }
          continue;
        }
        const status = await safeParseJson(statusResponse);
        if (!statusResponse.ok) {
          if ((statusResponse.status >= 500 || statusResponse.status === 429) && transientErrors < MAX_POLL_RETRIES) {
            transientErrors += 1;
            continue;
          }
          throw new Error(formatApiError(status, "Could not check generation progress."));
        }
        transientErrors = 0;
        setJob(current => ({ ...current, ...status }));
        if (status.status === "succeeded" && status.audio_url) {
          const { url, mimeType } = await studioFetchBlobUrl(API + status.audio_url);
          if (!pollRef.current) {
            URL.revokeObjectURL(url);
            break;
          }
          const finalFmt = formatFromMime(mimeType, form.audio_format || "mp3");
          setResultFormat(finalFmt);
          setAudioUrl(url);
          const engineObj = (provider.engines || DEFAULT_ENGINES).find(item => item.id === (status.engine || form.engine));
          const trackTitle = form.title.trim() || "Devotional Song";
          const downloadName = buildDescriptiveFileName({
            prefix: "SanatanSong",
            title: form.title || form.caption || form.lyrics.slice(0, 48),
            fallback: form.language || "Bhajan",
            ext: finalFmt,
          });
          setTracks(prev => [
            {
              id: data.job_id,
              title: trackTitle,
              engineLabel: engineObj?.label || status.engine || form.engine,
              duration_seconds: Number(status.duration_seconds || data.duration_seconds || (form.duration_seconds === "auto" ? 35 : form.duration_seconds)),
              format: finalFmt,
              audioUrl: url,
              downloadName,
              createdAt: new Date().toLocaleTimeString(),
            },
            ...prev,
          ]);
          break;
        }
        if (status.status === "failed") throw new Error(status.error || "The music model could not complete this song.");
        attempts += 1;
      }
      if (attempts >= 450) throw new Error("This generation is taking longer than expected. Your job may still be running; check again later.");
    } catch (e) {
      setError(e.message || "Song generation failed.");
    } finally {
      setBusy(false);
      pollRef.current = false;
    }
  }

  const engines = Array.isArray(provider.engines) && provider.engines.length ? provider.engines : DEFAULT_ENGINES;
  const activePreset = SANATAN_PRESETS.find(item => item.id === activePresetId) || null;
  const totalParts = Number(job?.total_parts || 1);
  const currentPart = Math.min(totalParts, Math.max(1, Number(job?.current_part || 1)));
  const progressPercent = totalParts > 1 ? Math.round((currentPart / totalParts) * 100) : 0;

  return <section className="content voice-studio song-studio">
    <div className="page-heading">
      <div className="eyebrow"><span /> MUSIC PRODUCTION</div>
      <h1>Songs <em>Studio.</em></h1>
      <p>Create original devotional songs up to 10 minutes with multi-engine failover, chunked stitching, and Sanatan presets.</p>
    </div>

    <div className="voice-status-row">
      <div>
        <Music2 size={20} />
        <div>
          <strong>{provider.reachable ? "Multi-engine music studio ready" : provider.configured ? "Music engines offline" : "Music engine not connected"}</strong>
          <span>{provider.message}</span>
        </div>
      </div>
      <button className="secondary-btn" type="button" onClick={checkProvider} disabled={provider.checking}>
        <RefreshCw size={14} />{provider.checking ? "Checking…" : "Check engines"}
      </button>
    </div>

    <form className="form-panel" onSubmit={generate}>
      <div style={{ marginBottom: "14px", padding: "12px", borderRadius: "10px", background: "rgba(255, 255, 255, 0.03)", border: "1px solid rgba(255, 215, 130, 0.18)" }}>
        <div className="song-label-row" style={{ marginBottom: "6px" }}>
          <label htmlFor="quick-test-sample" style={{ fontWeight: 600 }}>Quick Test Sample (Auto-Fill Lyrics &amp; Style)</label>
          {quickTestPresetId && (
            <span style={{ fontSize: "12px", padding: "2px 8px", borderRadius: "999px", background: "rgba(46, 204, 113, 0.16)", color: "#8ff0b3", border: "1px solid rgba(46, 204, 113, 0.35)" }}>
              Loaded Test Preset — Click Generate to Test Sur &amp; Diction
            </span>
          )}
        </div>
        <select
          id="quick-test-sample"
          value={quickTestPresetId}
          onChange={e => applyQuickTestPreset(e.target.value)}
          disabled={busy}
          style={{ width: "100%" }}
        >
          <option value="">-- Select a 1-Click Hindi / Sanskrit Singing Test Preset --</option>
          {QUICK_SONG_TEST_PRESETS.map(item => (
            <option key={item.id} value={item.id}>{item.label}</option>
          ))}
        </select>
      </div>

      <div className="voice-section-title"><Sparkles size={18} /><strong>Sanatan style presets</strong></div>
      <div className="song-presets">
        {SANATAN_PRESETS.map(preset => (
          <button
            key={preset.id}
            type="button"
            className={`secondary-btn song-preset-btn${activePresetId === preset.id ? " active" : ""}`}
            onClick={() => applyPreset(preset)}
            disabled={busy}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="song-label-row" style={{ marginBottom: "8px" }}>
        <div className="voice-section-title" style={{ margin: 0 }}><AudioLines size={18} /><strong>Song brief</strong></div>
        <button
          type="button"
          className="song-clear-btn"
          onClick={resetSongFields}
          disabled={busy}
          title="Reset title, style, lyrics & settings to defaults"
        >
          <RotateCcw size={12} /> Reset All
        </button>
      </div>
      {undoClear && (
        <div className="undo-toast" role="status">
          <span>Cleared {undoClear.label}.</span>
          <button
            type="button"
            className="text-copy-btn"
            onClick={() => {
              setForm(current => ({ ...current, [undoClear.field]: undoClear.value }));
              setUndoClear(null);
            }}
          >
            Undo
          </button>
        </div>
      )}
      <div className="song-fields">
        <div className="song-field song-field-stack">
          <div className="song-input-group">
            <div className="song-label-row">
              <label htmlFor="song-title">Title</label>
              <button
                type="button"
                className="song-clear-btn"
                disabled={!form.title.trim() || busy}
                onClick={() => {
                  setUndoClear({ field: "title", label: "Title", value: form.title });
                  setForm(current => ({ ...current, title: "" }));
                }}
                aria-label="Clear title"
              >
                <X size={12} /> Clear
              </button>
            </div>
            <input
              id="song-title"
              className="voice-textarea song-title-input"
              value={form.title}
              onChange={e => { setForm({ ...form, title: e.target.value }); if (undoClear?.field === "title") setUndoClear(null); }}
              placeholder="e.g. Shri Hanuman Chalisa (optional download name)"
            />
          </div>
          <div className="song-input-group">
            <div className="song-label-row">
              <label htmlFor="song-direction">Style</label>
              <button
                type="button"
                className="song-clear-btn"
                disabled={!form.caption.trim() || busy}
                onClick={() => {
                  setUndoClear({ field: "caption", label: "Style", value: form.caption });
                  setActivePresetId("");
                  setForm(current => ({ ...current, caption: "" }));
                }}
                aria-label="Clear style"
              >
                <X size={12} /> Clear
              </button>
            </div>
            <textarea
              id="song-direction"
              className="voice-textarea song-direction-input"
              value={form.caption}
              onChange={e => { setForm({ ...form, caption: e.target.value }); if (undoClear?.field === "caption") setUndoClear(null); }}
              placeholder="Describe instruments, mood, tempo, and vocal feel — or tap a Sanatan preset above…"
              maxLength={2000}
            />
          </div>
        </div>
        <div className="song-field">
          <div className="song-label-row">
            <label htmlFor="song-lyrics">Lyrics</label>
            <div className="song-label-actions">
              {activePreset?.sampleLyrics && (
                <button
                  type="button"
                  className="song-template-btn"
                  onClick={applyPresetLyricsTemplate}
                  disabled={busy}
                >
                  Use {activePreset.label} template
                </button>
              )}
              <button
                type="button"
                className="song-clear-btn"
                disabled={!form.lyrics.trim() || busy}
                onClick={() => {
                  setUndoClear({ field: "lyrics", label: "Lyrics", value: form.lyrics });
                  setForm(current => ({ ...current, lyrics: "" }));
                  setError("");
                }}
                aria-label="Clear lyrics"
              >
                <X size={12} /> Clear
              </button>
            </div>
          </div>
          <textarea
            id="song-lyrics"
            className="voice-textarea song-lyrics-input"
            value={form.lyrics}
            onChange={e => { setForm({ ...form, lyrics: e.target.value }); if (undoClear?.field === "lyrics") setUndoClear(null); }}
            placeholder={"[Mukhda]\nयहाँ अपने भजन के बोल लिखें या paste करें…\n\n[Antara 1]\n…"}
            maxLength={12000}
            required
          />
        </div>
      </div>

      <div className="voice-controls">
        <label>Vocal direction
          <select value={form.vocal_style} onChange={e => setForm({ ...form, vocal_style: e.target.value })}>
            {VOCAL_DIRECTION_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          {form.vocal_style === "duet" && (
            <small className="song-field-hint">
              Duet mode respects explicit <code>[male]</code> / <code>[female]</code> tags or automatically alternates stanzas.
            </small>
          )}
        </label>
        <label>Music style
          <select value={form.music_style} onChange={e => setForm({ ...form, music_style: e.target.value })}>
            <option>Indian classical devotional bhajan</option>
            <option>Traditional temple bhajan with harmonium and tabla</option>
            <option>Cinematic orchestral devotional</option>
            <option>Shiva tandav inspired powerful percussion</option>
            <option>Soft meditation with bansuri and tanpura</option>
            <option>Folk devotional with dholak and manjira</option>
            <option>Acoustic soulful bhajan</option>
            <option>Chanting with devotional chorus</option>
          </select>
        </label>
        <div className="song-ref-control">
          <label htmlFor="song-ref-voice">Reference Singer Voice (Audio URL or Preset)</label>
          <select
            id="song-ref-voice"
            value={form.ref_audio_preset}
            onChange={e => {
              const nextVal = e.target.value;
              setVoiceBankMessage("");
              const matchedSaved = savedVoices.find(item => item.id === nextVal);
              setForm(current => ({
                ...current,
                ref_audio_preset: nextVal,
                vocal_style: matchedSaved?.category || current.vocal_style,
              }));
            }}
          >
            <option value="">Auto (Pure ACE-Step Melodic Singer)</option>
            {savedVoices.length > 0 && (
              <optgroup label="My Saved Indian Voices">
                {savedVoices.map(preset => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name} ({preset.category}{preset.duration_sec ? ` · ${Math.round(preset.duration_sec)}s` : ""})
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Built-in Presets">
              {builtinVoices.map(preset => (
                <option key={preset.id} value={preset.id}>{preset.name}</option>
              ))}
            </optgroup>
            <optgroup label="Custom">
              <option value="custom">Custom Audio URL…</option>
              <option value="upload">Upload Custom Singer Audio File…</option>
              <option value="none">None (Pure Prompt / Model Voice)</option>
            </optgroup>
          </select>

          {savedVoices.some(item => item.id === form.ref_audio_preset) && (
            <div className="song-saved-voice-card">
              <div className="song-saved-voice-head">
                <strong>Saved Voice Preview</strong>
                <button
                  type="button"
                  className="song-clear-btn song-delete-btn"
                  onClick={() => deleteSavedVoicePreset(form.ref_audio_preset)}
                  disabled={voiceBankBusy}
                >
                  <Trash2 size={12} /> Delete
                </button>
              </div>
              {savedPreviewUrl && <audio controls controlsList="nodownload" src={savedPreviewUrl} style={{ width: "100%" }} />}
            </div>
          )}

          {form.ref_audio_preset === "custom" && (
            <div className="song-ref-url-wrap">
              <input
                type="url"
                className="voice-textarea song-title-input"
                value={form.ref_audio_url}
                onChange={e => setForm({ ...form, ref_audio_url: e.target.value })}
                placeholder="https://example.com/indian-singer-reference.wav"
              />
              {form.ref_audio_url && (
                <button
                  type="button"
                  className="song-clear-btn"
                  onClick={() => setForm(current => ({ ...current, ref_audio_url: "" }))}
                  aria-label="Clear reference audio URL"
                >
                  <X size={12} /> Clear
                </button>
              )}
            </div>
          )}

          {form.ref_audio_preset === "upload" && (
            <div className="song-upload-voice-box">
              <div className="song-ref-url-wrap">
                <input
                  type="file"
                  accept="audio/*"
                  className="song-file-input"
                  onChange={handleRefAudioFile}
                />
                {form.ref_audio_name && (
                  <small className="song-field-hint">{form.ref_audio_name}</small>
                )}
                {form.ref_audio_data && (
                  <button
                    type="button"
                    className="song-clear-btn"
                    onClick={() => setForm(current => ({ ...current, ref_audio_data: "", ref_audio_name: "" }))}
                    aria-label="Clear uploaded reference audio"
                  >
                    <X size={12} /> Clear
                  </button>
                )}
              </div>

              {form.ref_audio_data && (
                <div className="song-save-preset-bar">
                  <audio controls controlsList="nodownload" src={form.ref_audio_data} style={{ width: "100%" }} />
                  <div className="song-save-preset-fields">
                    <input
                      type="text"
                      className="song-preset-name-input"
                      value={saveVoiceName}
                      onChange={e => setSaveVoiceName(e.target.value)}
                      placeholder="e.g. Awadhi Kirtan Male 1"
                      maxLength={80}
                    />
                    <select
                      value={saveVoiceCategory}
                      onChange={e => setSaveVoiceCategory(e.target.value)}
                      aria-label="Voice preset category"
                    >
                      <option value="male">Male</option>
                      <option value="female">Female</option>
                      <option value="duet">Duet</option>
                    </select>
                    <button
                      type="button"
                      className="secondary-btn song-save-voice-btn"
                      onClick={saveVoicePresetToBank}
                      disabled={voiceBankBusy}
                    >
                      <BookmarkPlus size={14} /> {voiceBankBusy ? "Saving…" : "Save to Dropdown"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {voiceBankMessage && <small className="song-field-hint">{voiceBankMessage}</small>}
        </div>
        <label>Language
          <select value={form.language} onChange={e => setForm({ ...form, language: e.target.value })}>
            <option value="hi">Hindi</option>
            <option value="sa">Sanskrit</option>
            <option value="en">English</option>
          </select>
        </label>
        <label>Duration
          <select
            value={form.duration_seconds}
            onChange={e => setForm({ ...form, duration_seconds: e.target.value === "auto" ? "auto" : Number(e.target.value) })}
          >
            {DURATION_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </label>
        <label>File format
          <select value={form.audio_format} onChange={e => setForm({ ...form, audio_format: e.target.value })}>
            <option value="mp3">MP3</option>
            <option value="wav">WAV (lossless)</option>
            <option value="flac">FLAC (lossless)</option>
          </select>
        </label>
        <label>AI Music Engine
          <select value={form.engine} onChange={e => setForm({ ...form, engine: e.target.value, model: e.target.value })}>
            {engines.map(eng => (
              <option key={eng.id} value={eng.id}>
                {eng.label}{eng.reachable === false ? " (auto-failover)" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>

      <button className="primary-btn voice-generate" type="submit" disabled={busy || (!provider.checking && !provider.reachable)}>
        <Music2 size={16} />{busy ? "Generating your song…" : "Generate devotional song"}
      </button>

      {!provider.checking && !provider.reachable && (
        <div className="service-warning" role="status">
          <strong>Song engine needs reconnection.</strong><br />
          {provider.message || "The in-app music engines are not connected yet."}<br />
          <span>No paid provider is used.</span>
        </div>
      )}

      {busy && (
        <div className="voice-status-row song-progress-card">
          <div>
            <LoaderCircle className="spin" size={18} />
            <div style={{ width: "100%" }}>
              <strong>
                {totalParts > 1 ? `Part ${currentPart}/${totalParts} · ` : ""}
                {job?.status || "Submitting job"}
              </strong>
              <span>
                {job?.progress_message || (job?.queue_position ? "Queue position: " + job.queue_position : "Tracking multi-engine generation…")}
              </span>
              {totalParts > 1 && (
                <div className="song-progress-bar" aria-label={`Part ${currentPart} of ${totalParts}`}>
                  <div className="song-progress-fill" style={{ width: `${progressPercent}%` }} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {error && <p className="notice" role="alert">{error}</p>}

      {job?.phonetic_lyrics && (
        <details className="plan-block" style={{ marginTop: 10 }}>
          <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13 }}>
            Phonetic Roman Hindi sent to ACE-Step 1.5 (Devanagari kept intact above)
          </summary>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, marginTop: 8, opacity: 0.9 }}>{job.phonetic_lyrics}</pre>
          {job.style_prompt && (
            <div style={{ fontSize: 11, marginTop: 6, opacity: 0.78 }}>
              <strong>Vocal Style Lock:</strong> {job.style_prompt}
            </div>
          )}
        </details>
      )}

      {audioUrl && (
        <div className="plan-block">
          <label>YOUR GENERATED SONG</label>
          <audio controls controlsList="nodownload" src={audioUrl} style={{ width: "100%" }} />
          <button
            className="secondary-btn"
            type="button"
            onClick={async () => {
              const resp = await fetch(audioUrl);
              const blob = await resp.blob();
              await exportMediaFile({
                blob,
                fileName: buildDescriptiveFileName({
                  prefix: "SanatanSong",
                  title: form.title || form.caption || form.lyrics.slice(0, 48),
                  fallback: form.language || "Bhajan",
                  ext: resultFormat,
                }),
                title: form.title || "Devotional Song",
              });
            }}
          >
            <Download size={14} /> Download {resultFormat.toUpperCase()}
          </button>
        </div>
      )}

      {tracks.length > 0 && (
        <div className="plan-block song-history">
          <label><History size={13} /> GENERATED TRACKS HISTORY ({tracks.length})</label>
          <div className="song-history-list">
            {tracks.map(track => (
              <div key={track.id} className="song-history-item">
                <div className="song-history-meta">
                  <strong>{track.title}</strong>
                  <span>{track.engineLabel} · {formatDurationLabel(track.duration_seconds)} · {track.format.toUpperCase()} · {track.createdAt}</span>
                </div>
                <audio controls controlsList="nodownload" src={track.audioUrl} style={{ width: "100%" }} />
                <button
                  className="secondary-btn"
                  type="button"
                  onClick={async () => {
                    const resp = await fetch(track.audioUrl);
                    const blob = await resp.blob();
                    await exportMediaFile({ blob, fileName: track.downloadName, title: track.title });
                  }}
                >
                  <Download size={13} /> Download {track.format.toUpperCase()}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <p className="service-warning">
        <ShieldCheck size={13} /> Devotional lyrics are automatically normalized for Hindi &amp; Sanskrit classical singing, and long tracks (&gt;3 min) chain sequential stanza chunks using reference continuity across 5 rotating HF tokens. Listen before publishing.
      </p>
    </form>
  </section>;
}
