import { useEffect, useMemo, useState } from "react";
import { AudioLines, Download, LoaderCircle, Mic2, RefreshCw, Search, ShieldCheck, Sparkles, Upload, Volume2 } from "lucide-react";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

export default function VoiceoverStudio() {
  const [status, setStatus] = useState(null);
  const [voices, setVoices] = useState([]);
  const [voiceId, setVoiceId] = useState("");
  const [textValue, setTextValue] = useState("");
  const [query, setQuery] = useState("");
  const [model, setModel] = useState("eleven_multilingual_v2");
  const [stability, setStability] = useState(0.5);
  const [similarity, setSimilarity] = useState(0.75);
  const [style, setStyle] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [audioUrl, setAudioUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingVoices, setLoadingVoices] = useState(false);
  const [error, setError] = useState("");
  const [cloneName, setCloneName] = useState("");
  const [cloneFile, setCloneFile] = useState(null);
  const [consent, setConsent] = useState(false);
  const [cloneBusy, setCloneBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function loadVoices() {
    setLoadingVoices(true); setError("");
    try {
      const response = await fetch(API + "/api/voiceover/voices");
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Could not load voices.");
      const items = data.voices || [];
      setVoices(items);
      if (!voiceId && items.length) setVoiceId(items[0].voice_id);
    } catch (e) { setError(e.message || "Voice library is unavailable."); }
    finally { setLoadingVoices(false); }
  }

  useEffect(() => {
    fetch(API + "/api/voiceover/status").then(r => r.json()).then(setStatus).catch(() => setStatus({elevenlabs_configured:false}));
  }, []);

  const filteredVoices = useMemo(() => voices.filter(v =>
    (v.name || "").toLowerCase().includes(query.toLowerCase()) ||
    (v.category || "").toLowerCase().includes(query.toLowerCase()) ||
    Object.values(v.labels || {}).join(" ").toLowerCase().includes(query.toLowerCase())
  ), [voices, query]);

  async function generate() {
    if (!textValue.trim() || !voiceId) return;
    setBusy(true); setError(""); setMessage(""); setAudioUrl("");
    try {
      const response = await fetch(API + "/api/voiceover/generate", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({text:textValue, voice_id:voiceId, model_id:model, stability, similarity_boost:similarity, style, speed})
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Speech generation failed.");
      setAudioUrl("data:" + data.mime_type + ";base64," + data.audio_data);
      setMessage("Your voice-over is ready.");
    } catch(e) { setError(e.message || "Could not generate speech."); }
    finally { setBusy(false); }
  }

  function downloadAudio() {
    if (!audioUrl) return;
    const a=document.createElement("a"); a.href=audioUrl; a.download="sanatan-voiceover.mp3";
    document.body.appendChild(a); a.click(); a.remove();
  }

  async function cloneVoice(event) {
    event.preventDefault();
    if (!cloneFile || !cloneName.trim() || !consent) return;
    setCloneBusy(true); setError(""); setMessage("");
    try {
      const body=new FormData(); body.append("name",cloneName); body.append("consent","true"); body.append("sample",cloneFile);
      const response=await fetch(API+"/api/voiceover/clone",{method:"POST",body});
      const data=await response.json();
      if(!response.ok) throw new Error(data.detail || "Voice cloning failed.");
      setMessage("Voice clone created. Refresh the voice library to select it.");
      setCloneName(""); setCloneFile(null); await loadVoices();
    } catch(e) { setError(e.message || "Could not create voice clone."); }
    finally { setCloneBusy(false); }
  }

  return <section className="content voice-studio">
    <div className="page-heading"><div className="eyebrow"><span/> AUDIO PRODUCTION WORKSPACE</div><h1>Your voice.<br/><em>Your story.</em></h1><p>Create Hindi and multilingual narration, explore voice choices, and prepare authorized voice clones in one place.</p></div>
    <div className="voice-status-row">
      <div><AudioLines size={20}/><div><strong>ElevenLabs Voice Engine</strong><span>{status?.elevenlabs_configured ? "Connected · generation only runs when you press Generate" : "Setup required · add your API key in Render to unlock voice services"}</span></div></div>
      <button className="secondary-btn" type="button" onClick={loadVoices} disabled={!status?.elevenlabs_configured || loadingVoices}>{loadingVoices ? <LoaderCircle className="spin" size={15}/> : <RefreshCw size={15}/>} Load voices</button>
    </div>
    {!status?.elevenlabs_configured && <div className="notice"><ShieldCheck size={16}/>No voice credits are used by this screen until you generate audio. Connect ELEVENLABS_API_KEY in Render Environment settings to load voices and enable cloning.</div>}
    <div className="voice-layout">
      <div className="form-panel">
        <div className="voice-section-title"><Volume2 size={17}/><strong>01 · Text to voice</strong></div>
        <label className="field-label">YOUR SCRIPT / DIALOGUE</label>
        <textarea className="text-input voice-textarea" value={textValue} onChange={e=>setTextValue(e.target.value)} placeholder="अपना हिंदी संवाद या narration यहाँ लिखें या paste करें…" maxLength={10000}/>
        <div className="voice-meta"><span>{textValue.length.toLocaleString()} / 10,000 characters</span><span>Hindi · English · Multilingual</span></div>
        <label className="field-label">VOICE LIBRARY</label>
        <div className="voice-search"><Search size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search Adam, Marcus, narrator, male…"/></div>
        <select className="text-input" value={voiceId} onChange={e=>setVoiceId(e.target.value)}>
          <option value="">Choose a voice</option>
          {filteredVoices.map(v=><option key={v.voice_id} value={v.voice_id}>{v.name} · {v.category || "Voice"}</option>)}
        </select>
        {voiceId && voices.find(v=>v.voice_id===voiceId)?.preview_url && <audio className="voice-preview" controls src={voices.find(v=>v.voice_id===voiceId).preview_url}/>}
        <label className="field-label">SPEECH MODEL</label>
        <select className="text-input" value={model} onChange={e=>setModel(e.target.value)}>
          <option value="eleven_multilingual_v2">Multilingual v2 · Natural narration</option>
          <option value="eleven_flash_v2_5">Flash v2.5 · Faster generation</option>
          <option value="eleven_v3">Eleven v3 · Expressive delivery</option>
        </select>
        <div className="voice-controls">
          <label>Stability <b>{stability.toFixed(2)}</b><input type="range" min="0" max="1" step="0.05" value={stability} onChange={e=>setStability(Number(e.target.value))}/></label>
          <label>Similarity <b>{similarity.toFixed(2)}</b><input type="range" min="0" max="1" step="0.05" value={similarity} onChange={e=>setSimilarity(Number(e.target.value))}/></label>
          <label>Style <b>{style.toFixed(2)}</b><input type="range" min="0" max="1" step="0.05" value={style} onChange={e=>setStyle(Number(e.target.value))}/></label>
          <label>Speed <b>{speed.toFixed(2)}×</b><input type="range" min="0.7" max="1.2" step="0.05" value={speed} onChange={e=>setSpeed(Number(e.target.value))}/></label>
        </div>
        <button className="primary-btn voice-generate" type="button" onClick={generate} disabled={!status?.elevenlabs_configured || busy || !voiceId || !textValue.trim()}>{busy?<LoaderCircle className="spin" size={16}/>:<Sparkles size={16}/>} {busy?"Generating voice…":"Generate voice-over"}</button>
        {audioUrl && <div className="audio-result"><strong>Voice-over preview</strong><audio controls src={audioUrl}/><button className="secondary-btn" onClick={downloadAudio}><Download size={15}/> Download MP3</button></div>}
        {message && <div className="notice">{message}</div>}
        {error && <div className="notice"><Mic2 size={15}/>{error}</div>}
      </div>
      <div className="voice-side">
        <div className="form-panel clone-panel">
          <div className="voice-section-title"><Mic2 size={17}/><strong>02 · Clone your voice</strong></div>
          <p>Upload a clean recording to create an Instant Voice Clone. Use only your own voice or a voice you have explicit permission to clone.</p>
          <form onSubmit={cloneVoice}>
            <label className="field-label">VOICE NAME</label>
            <input className="text-input" value={cloneName} onChange={e=>setCloneName(e.target.value)} placeholder="e.g. My Hindi Narration Voice"/>
            <label className="field-label">AUDIO SAMPLE</label>
            <label className="file-drop"><Upload size={18}/><span>{cloneFile ? cloneFile.name : "Choose WAV, MP3 or M4A audio"}</span><input type="file" accept="audio/*" onChange={e=>setCloneFile(e.target.files?.[0] || null)}/></label>
            <label className="consent-line"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> I confirm this is my voice or I have explicit permission to clone it.</label>
            <button className="secondary-btn clone-submit" type="submit" disabled={!status?.elevenlabs_configured || cloneBusy || !cloneFile || !cloneName.trim() || !consent}>{cloneBusy?<LoaderCircle className="spin" size={15}/>:<Mic2 size={15}/>} {cloneBusy?"Creating voice…":"Create instant voice clone"}</button>
          </form>
          <p className="fine-print">Voice cloning and generated speech may consume plan credits. Check your provider plan before use. Professional Voice Clone may require a higher subscription tier.</p>
        </div>
        <div className="note-card"><ShieldCheck size={17}/><div><strong>Private and permission-based</strong><p>Your API key stays on the backend. Voice samples are sent to ElevenLabs only when you submit the cloning form.</p></div></div>
      </div>
    </div>
  </section>;
}
