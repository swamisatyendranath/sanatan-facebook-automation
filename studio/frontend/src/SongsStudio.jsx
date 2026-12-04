import { useEffect, useRef, useState } from "react";
import { AudioLines, Download, ExternalLink, LoaderCircle, Music2, RefreshCw, ShieldCheck } from "lucide-react";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";
const initial = { caption: "A premium devotional bhajan for Lord Shiva, soulful Indian classical melody, warm male lead vocal, harmonium, bansuri, tabla and tanpura, gradual cinematic build, clear devotional pronunciation.", lyrics: "", duration_seconds: 180, language: "hi", model: "acestep-v15-xl-turbo" };

export default function SongsStudio() {
  const [form, setForm] = useState(initial);
  const [provider, setProvider] = useState({ checking: true, configured: false, reachable: false, models: [], default_model: "", message: "Checking the music engine…" });
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [audioUrl, setAudioUrl] = useState("");
  const pollRef = useRef(false);

  async function checkProvider() {
    setProvider(current => ({ ...current, checking: true }));
    try {
      const response = await fetch(API + "/api/songs/status");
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
    };
  }, []);

  async function generate(event) {
    event.preventDefault();
    if (!form.lyrics.trim()) { setError("Please add your bhajan lyrics first."); return; }
    setBusy(true); setError(""); setJob(null); setAudioUrl(""); pollRef.current = true;
    try {
      const response = await fetch(API + "/api/songs/generate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, duration_seconds: Number(form.duration_seconds) })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Song generation could not start.");
      setJob(data);
      let attempts = 0;
      while (pollRef.current && attempts < 180) {
        await new Promise(resolve => window.setTimeout(resolve, 2000));
        if (!pollRef.current) break;
        const statusResponse = await fetch(API + "/api/songs/jobs/" + encodeURIComponent(data.job_id));
        const status = await statusResponse.json();
        if (!statusResponse.ok) throw new Error(status.detail || "Could not check generation progress.");
        setJob(current => ({ ...current, ...status }));
        if (status.status === "succeeded" && status.audio_url) { setAudioUrl(API + status.audio_url); break; }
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
    {!provider.reachable && <div className="form-panel" style={{marginBottom:16}}>
      <div className="voice-section-title"><Music2 size={18}/><strong>Free ACE-Step online workflow</strong></div>
      <p>Use ACE Music in your browser with the free ACE-Step v1.5 XL model. This does not require Colab or a GPU on your device.</p>
      <p><strong>Important:</strong> The free ACE Music website and its API are separate. API access is billed separately, so this Studio will not call the paid API or use any credits automatically.</p>
      <a className="primary-btn" href="https://acemusic.ai/create" target="_blank" rel="noopener noreferrer" style={{display:"inline-flex",alignItems:"center",gap:8,textDecoration:"none"}}>Open ACE Music <ExternalLink size={15}/></a>
      <ol style={{paddingLeft:22,lineHeight:1.8}}>
        <li>Choose <strong>ACE-Step v1.5 XL</strong> in the model picker.</li>
        <li>Choose Custom, paste your lyrics and the Music direction from this Studio.</li>
        <li>Generate, download the MP3, then keep it for your video project.</li>
      </ol>
    </div>}
    <form className="form-panel" onSubmit={generate}>
      <div className="voice-section-title"><AudioLines size={18}/><strong>Song brief</strong></div>
      <div className="song-fields"><div className="song-field"><label htmlFor="song-direction">Music direction</label><textarea id="song-direction" className="voice-textarea song-direction-input" value={form.caption} onChange={e=>setForm({...form,caption:e.target.value})} maxLength={2000} required/></div>
      <div className="song-field"><label htmlFor="song-lyrics">Bhajan lyrics</label><textarea id="song-lyrics" className="voice-textarea song-lyrics-input" value={form.lyrics} onChange={e=>setForm({...form,lyrics:e.target.value})} placeholder={"[Mukhda]\nयहाँ अपने भजन के बोल लिखें…\n\n[Antara 1]\n…"} maxLength={12000} required/></div></div>
      <div className="voice-controls">
        <label>Language<select value={form.language} onChange={e=>setForm({...form,language:e.target.value})}><option value="hi">Hindi</option><option value="sa">Sanskrit</option><option value="en">English</option></select></label>
        <label>Duration<select value={form.duration_seconds} onChange={e=>setForm({...form,duration_seconds:Number(e.target.value)})}>{[60,120,180,240,300,360,420,480,540,600].map(n=><option key={n} value={n}>{Math.floor(n/60)}:{String(n%60).padStart(2,"0")} minutes</option>)}</select></label>
        <label>Music model<select value={form.model} onChange={e=>setForm({...form,model:e.target.value})}>{(provider.models || []).map(item => { const name = typeof item === "string" ? item : item?.name; return name ? <option key={name} value={name}>{name === "acestep-v15-xl-turbo" ? "ACE-Step 1.5 XL Turbo" : name === "acestep-v15-xl-sft" ? "ACE-Step 1.5 XL SFT" : name === "acestep-v15-xl-base" ? "ACE-Step 1.5 XL Base" : name}</option> : null; })}</select></label>
      </div>
      <button className="primary-btn voice-generate" type="submit" disabled={busy || !provider.reachable}><Music2 size={16}/>{busy ? "Generating your song…" : "Generate devotional song"}</button>
      {!provider.reachable && <div className="service-warning" role="status"><strong>Song engine needs reconnection.</strong><br/>{provider.message || "Reconnect the Colab GPU server, then check the engine again."}<br/><span>No paid provider or automatic fallback is used.</span></div>}
      {busy && <div className="voice-status-row"><div><LoaderCircle className="spin" size={18}/><div><strong>{job?.status || "Submitting job"}</strong><span>{job?.queue_position ? "Queue position: " + job.queue_position : "Please keep this page open while the job runs."}</span></div></div></div>}
      {error && <p className="notice" role="alert">{error}</p>}
      {audioUrl && <div className="plan-block"><label>YOUR GENERATED SONG</label><audio controls src={audioUrl} style={{width:"100%"}}/><a className="secondary-btn" href={audioUrl} download="sanatan-bhajan.mp3"><Download size={14}/> Download MP3</a></div>}
      <p className="service-warning"><ShieldCheck size={13}/> Free-first provider connection. Hindi/Sanskrit pronunciation and musical quality must be auditioned; language selection is not a quality guarantee.</p>
    </form>
  </section>;
}
