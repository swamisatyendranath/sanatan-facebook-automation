import { useEffect, useRef, useState } from "react";
import { AudioLines, Download, LoaderCircle, Music2, RefreshCw, ShieldCheck } from "lucide-react";
import { studioFetch, studioFetchBlobUrl } from "./studioApi.js";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";
function formatFromMime(mimeType, fallback = "mp3") {
  if (mimeType === "audio/wav" || mimeType === "audio/x-wav") return "wav";
  if (mimeType === "audio/flac" || mimeType === "audio/x-flac") return "flac";
  if (mimeType === "audio/mpeg" || mimeType === "audio/mp3") return "mp3";
  if (mimeType === "audio/ogg") return "ogg";
  return fallback;
}
function fileSlug(value, fallback = "sanatan-bhajan") {
  return String(value || "").normalize("NFKD").replace(/[\\u0300-\\u036f]/g, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 64) || fallback;
}
function fileStamp() {
  const d=new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}_${String(d.getHours()).padStart(2,"0")}-${String(d.getMinutes()).padStart(2,"0")}-${String(d.getSeconds()).padStart(2,"0")}`;
}
const initial = { title: "", caption: "A premium devotional bhajan with a soulful Indian classical melody, harmonium, bansuri, tabla and tanpura, gradual cinematic build, clear devotional pronunciation.", lyrics: "", duration_seconds: 180, language: "hi", model: "acestep-v15-turbo", vocal_style: "Warm Indian male lead vocal", music_style: "Indian classical devotional bhajan", audio_format: "mp3" };

export default function SongsStudio() {
  const [form, setForm] = useState(initial);
  const [provider, setProvider] = useState({ checking: true, configured: false, reachable: false, models: [], default_model: "", message: "Checking the music engine…" });
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [audioUrl, setAudioUrl] = useState("");
  const [resultFormat, setResultFormat] = useState("mp3");
  const pollRef = useRef(false);
  const audioObjectUrlRef = useRef("");

  function replaceAudioUrl(nextUrl = "") {
    if (audioObjectUrlRef.current && audioObjectUrlRef.current.startsWith("blob:")) {
      URL.revokeObjectURL(audioObjectUrlRef.current);
    }
    audioObjectUrlRef.current = nextUrl;
    setAudioUrl(nextUrl);
  }

  async function checkProvider() {
    setProvider(current => ({ ...current, checking: true }));
    try {
      const response = await studioFetch(API + "/api/songs/status");
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Could not check music engine.");
      setProvider({ ...data, checking: false });
      if (Array.isArray(data.models) && data.models.length) {
        const names = data.models.map(item => typeof item === "string" ? item : item?.name).filter(Boolean);
        setForm(current => ({ ...current, model: names.includes("acestep-v15-xl-turbo") ? "acestep-v15-xl-turbo" : (data.default_model && names.includes(data.default_model) ? data.default_model : (names.includes(current.model) ? current.model : names[0])) }));
      }
    } catch (e) {
      setProvider(current => ({ ...current, checking: false, message: current.reachable ? "Temporary status-check failure; the last successful connection is retained and the Studio will retry automatically." : (e.message || "Music engine status unavailable.") }));
    }
  }
  useEffect(() => {
    checkProvider();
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
      replaceAudioUrl("");
    };
  }, []);

  async function generate(event) {
    event.preventDefault();
    if (!form.lyrics.trim()) { setError("Please add your bhajan lyrics first."); return; }
    setBusy(true); setError(""); setJob(null); replaceAudioUrl(""); setResultFormat(form.audio_format || "mp3"); pollRef.current = true;
    try {
      const response = await studioFetch(API + "/api/songs/generate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, caption: `${form.caption.trim()}. Vocal character: ${form.vocal_style}. Arrangement: ${form.music_style}.`, duration_seconds: Number(form.duration_seconds) })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Song generation could not start.");
      setJob(data);
      let attempts = 0;
      while (pollRef.current && attempts < 180) {
        await new Promise(resolve => window.setTimeout(resolve, 2000));
        if (!pollRef.current) break;
        const statusResponse = await studioFetch(API + "/api/songs/jobs/" + encodeURIComponent(data.job_id));
        const status = await statusResponse.json();
        if (!statusResponse.ok) throw new Error(status.detail || "Could not check generation progress.");
        setJob(current => ({ ...current, ...status }));
        if (status.status === "succeeded" && status.audio_url) {
          const { url, mimeType } = await studioFetchBlobUrl(API + status.audio_url);
          if (!pollRef.current) {
            URL.revokeObjectURL(url);
            break;
          }
          setResultFormat(formatFromMime(mimeType, form.audio_format || "mp3"));
          replaceAudioUrl(url);
          break;
        }
        if (status.status === "failed") throw new Error(status.error || "The music model could not complete this song.");
        attempts += 1;
      }
      if (attempts >= 180) throw new Error("This generation is taking longer than expected. Your job may still be running; check again later.");
    } catch (e) { setError(e.message || "Song generation failed."); }
    finally { setBusy(false); pollRef.current = false; }
  }

  return <section className="content voice-studio song-studio">
    <div className="page-heading"><div className="eyebrow"><span/> MUSIC PRODUCTION</div><h1>Songs <em>Studio.</em></h1><p>Create original devotional songs with editable lyrics, music direction and long-form duration.</p></div>
    <div className="voice-status-row"><div><Music2 size={20}/><div><strong>{provider.reachable ? "ACE-Step music engine reachable" : provider.configured ? "Music engine configured, offline" : "Music engine not connected"}</strong><span>{provider.message}</span></div></div><button className="secondary-btn" type="button" onClick={checkProvider} disabled={provider.checking}><RefreshCw size={14}/>{provider.checking ? "Checking…" : "Check engine"}</button></div>
    <form className="form-panel" onSubmit={generate}>
      <div className="voice-section-title"><AudioLines size={18}/><strong>Song brief</strong></div>
      <div className="song-fields"><div className="song-field"><label htmlFor="song-title">Song title (for your download)</label><input id="song-title" className="voice-textarea song-title-input" value={form.title} onChange={e=>setForm({...form,title:e.target.value})} placeholder="e.g. Mahadev Shambhu"/><label htmlFor="song-direction">Music direction</label><textarea id="song-direction" className="voice-textarea song-direction-input" value={form.caption} onChange={e=>setForm({...form,caption:e.target.value})} maxLength={2000} required/></div>
      <div className="song-field"><label htmlFor="song-lyrics">Bhajan lyrics</label><textarea id="song-lyrics" className="voice-textarea song-lyrics-input" value={form.lyrics} onChange={e=>setForm({...form,lyrics:e.target.value})} placeholder={"[Mukhda]\nयहाँ अपने भजन के बोल लिखें…\n\n[Antara 1]\n…"} maxLength={12000} required/></div></div>
      <div className="voice-controls">
        <label>Vocal direction<select value={form.vocal_style} onChange={e=>setForm({...form,vocal_style:e.target.value})}><option>Warm Indian male lead vocal</option><option>Soft Indian female lead vocal</option><option>Male and female devotional duet</option><option>Powerful classical male vocal</option><option>Gentle female classical vocal</option><option>Group devotional chorus</option><option>Instrumental only</option></select></label>
        <label>Music style<select value={form.music_style} onChange={e=>setForm({...form,music_style:e.target.value})}><option>Indian classical devotional bhajan</option><option>Traditional temple bhajan with harmonium and tabla</option><option>Cinematic orchestral devotional</option><option>Shiva tandav inspired powerful percussion</option><option>Soft meditation with bansuri and tanpura</option><option>Folk devotional with dholak and manjira</option><option>Acoustic soulful bhajan</option><option>Chanting with devotional chorus</option></select></label>
        <label>Language<select value={form.language} onChange={e=>setForm({...form,language:e.target.value})}><option value="hi">Hindi</option><option value="sa">Sanskrit</option><option value="en">English</option></select></label>
        <label>Duration<select value={form.duration_seconds} onChange={e=>setForm({...form,duration_seconds:Number(e.target.value)})}>{[60,120,180,240,300,360,420,480,540,600].map(n=><option key={n} value={n}>{Math.floor(n/60)}:{String(n%60).padStart(2,"0")} minutes</option>)}</select></label>
        <label>File format<select value={form.audio_format} onChange={e=>setForm({...form,audio_format:e.target.value})}><option value="mp3">MP3</option><option value="wav">WAV (larger file)</option></select></label>
        <label>Music model<select value={form.model} onChange={e=>setForm({...form,model:e.target.value})}>{(provider.models || []).map(item => { const name = typeof item === "string" ? item : item?.name; return name ? <option key={name} value={name}>{name === "acestep-v15-xl-turbo" ? "ACE-Step 1.5 XL Turbo" : name === "acestep-v15-xl-sft" ? "ACE-Step 1.5 XL SFT" : name === "acestep-v15-xl-base" ? "ACE-Step 1.5 XL Base" : name}</option> : null; })}</select></label>
      </div>
      <button className="primary-btn voice-generate" type="submit" disabled={busy || !provider.reachable}><Music2 size={16}/>{busy ? "Generating your song…" : "Generate devotional song"}</button>
      {!provider.reachable && <div className="service-warning" role="status"><strong>Song engine needs reconnection.</strong><br/>{provider.message || "The in-app ACE-Step provider is not connected yet. External browser generation is not used by this Studio."}<br/><span>No paid provider or automatic fallback is used.</span></div>}
      {busy && <div className="voice-status-row"><div><LoaderCircle className="spin" size={18}/><div><strong>{job?.status || "Submitting job"}</strong><span>{job?.queue_position ? "Queue position: " + job.queue_position : "The Studio is tracking your generation job."}</span></div></div></div>}
      {error && <p className="notice" role="alert">{error}</p>}
      {audioUrl && <div className="plan-block"><label>YOUR GENERATED SONG</label><audio controls src={audioUrl} style={{width:"100%"}}/><a className="secondary-btn" href={audioUrl} download={`${fileSlug(form.title || form.caption || form.lyrics)}_${form.language || "audio"}_${fileStamp()}.${resultFormat}`}><Download size={14}/> Download {resultFormat.toUpperCase()}</a></div>}
      <p className="service-warning"><ShieldCheck size={13}/> Vocal direction is a prompt to the model, not a guaranteed singer identity. Listen to each result before publishing. Free-first provider connection; no paid fallback is used.</p>
    </form>
  </section>;
}
