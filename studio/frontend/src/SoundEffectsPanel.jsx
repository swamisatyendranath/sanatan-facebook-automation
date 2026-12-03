import { useState } from "react";
import { AudioLines, Play, Pause, Plus, Trash2, Droplets, CloudRain, Waves, Ghost, Sprout, Bell } from "lucide-react";

const SOUND_TYPES = [
  { id: "horror", name: "Horror atmosphere", category: "Horror", detail: "Dark cinematic drone and eerie rising tone", icon: Ghost, duration: 7 },
  { id: "water", name: "Water running", category: "Water & nature", detail: "Soft flowing stream with gentle movement", icon: Waves, duration: 7 },
  { id: "droplets", name: "Water droplets", category: "Water & nature", detail: "Individual clear drops with natural spacing", icon: Droplets, duration: 5 },
  { id: "rain", name: "Rainfall", category: "Weather", detail: "Continuous soft rain with fine patter", icon: CloudRain, duration: 8 },
  { id: "plant", name: "Magical plant growth", category: "Fantasy & magic", detail: "Gentle rising shimmer and organic sparkle", icon: Sprout, duration: 6 },
  { id: "bells", name: "Temple bells", category: "Devotional", detail: "Soft layered metallic bell tones", icon: Bell, duration: 6 }
];

function wavDataUrl(buffer) {
  const channels = buffer.numberOfChannels, frames = buffer.length, rate = buffer.sampleRate;
  const bytes = new ArrayBuffer(44 + frames * channels * 2), view = new DataView(bytes);
  const write = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  write(0, "RIFF"); view.setUint32(4, 36 + frames * channels * 2, true); write(8, "WAVE"); write(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true); view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  write(36, "data"); view.setUint32(40, frames * channels * 2, true);
  let offset = 44;
  for (let i = 0; i < frames; i++) for (let ch = 0; ch < channels; ch++) {
    const sample = Math.max(-1, Math.min(1, buffer.getChannelData(ch)[i]));
    view.setInt16(offset, sample < 0 ? sample * 32768 : sample * 32767, true); offset += 2;
  }
  let binary = ""; const bytesView = new Uint8Array(bytes);
  for (let i = 0; i < bytesView.length; i += 0x8000) binary += String.fromCharCode(...bytesView.subarray(i, i + 0x8000));
  return "data:audio/wav;base64," + btoa(binary);
}

async function createSound(type, seconds) {
  const rate = 24000, length = Math.ceil(rate * seconds);
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Offline) throw new Error("Sound generation is not supported by this browser.");
  const ctx = new Offline(1, length, rate), master = ctx.createGain();
  master.gain.value = 0.45; master.connect(ctx.destination);
  const noise = () => {
    const b = ctx.createBuffer(1, length, rate), d = b.getChannelData(0);
    for (let i = 0; i < length; i++) d[i] = Math.random() * 2 - 1;
    const s = ctx.createBufferSource(); s.buffer = b; s.connect(master); return s;
  };
  const tone = (freq, start, dur, volume, wave = "sine", endFreq = freq) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = wave; o.frequency.setValueAtTime(freq, start); o.frequency.exponentialRampToValueAtTime(Math.max(1, endFreq), start + dur);
    g.gain.setValueAtTime(0.0001, start); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), start + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    o.connect(g); g.connect(master); o.start(start); o.stop(start + dur + 0.02);
  };
  if (type === "horror") {
    tone(48, 0, seconds, 0.28, "triangle", 34); tone(73, 0.2, seconds - 0.2, 0.12, "sawtooth", 41);
    for (let i = 0; i < 5; i++) tone(420 + i * 83, 1 + i * 1.05, 0.55, 0.07, "sine", 180);
    const n = noise(), filter = ctx.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = 380; n.disconnect(); n.connect(filter); filter.connect(master); n.start(); n.stop(seconds);
  } else if (type === "water" || type === "rain") {
    const n = noise(), filter = ctx.createBiquadFilter(); filter.type = type === "rain" ? "highpass" : "lowpass";
    filter.frequency.value = type === "rain" ? 1600 : 850; filter.Q.value = 0.7; n.disconnect(); n.connect(filter);
    const g = ctx.createGain(); g.gain.value = type === "rain" ? 0.19 : 0.3; filter.connect(g); g.connect(master); n.start(); n.stop(seconds);
    if (type === "rain") for (let i = 0; i < 35; i++) tone(1800 + Math.random() * 2200, Math.random() * seconds, 0.05 + Math.random() * 0.08, 0.025, "sine", 900);
    else { const lfo = ctx.createOscillator(), lg = ctx.createGain(); lfo.frequency.value = 0.22; lg.gain.value = 220; lfo.connect(lg); lg.connect(filter.frequency); lfo.start(); lfo.stop(seconds); }
  } else if (type === "droplets") {
    for (let i = 0; i < 13; i++) { const t = 0.15 + i * 0.37 + Math.random() * 0.16; if (t < seconds - 0.2) tone(1250 + Math.random() * 700, t, 0.24, 0.22, "sine", 380); }
  } else if (type === "plant") {
    for (let i = 0; i < 22; i++) { const t = i * 0.24; tone(380 + i * 48, t, 0.38, 0.09, "sine", 850 + i * 65); }
    const n = noise(), filter = ctx.createBiquadFilter(); filter.type = "highpass"; filter.frequency.value = 4200; n.disconnect(); n.connect(filter);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, 0); g.gain.linearRampToValueAtTime(0.08, seconds * 0.75); g.gain.linearRampToValueAtTime(0.0001, seconds); filter.connect(g); g.connect(master); n.start(); n.stop(seconds);
  } else if (type === "bells") {
    [0, 1.8, 3.6].forEach((t, i) => { tone(660 - i * 85, t, 2.2, 0.22, "sine", 640 - i * 85); tone(1320 - i * 170, t, 1.6, 0.06, "sine", 1250 - i * 160); });
  }
  const rendered = await ctx.startRendering();
  return wavDataUrl(rendered);
}

export default function SoundEffectsPanel({ effects, onChange }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [previewing, setPreviewing] = useState("");
  const [startAt, setStartAt] = useState("0");
  const [volume, setVolume] = useState("35");

  async function add(item) {
    setBusy(item.id); setError("");
    try {
      const dataUrl = await createSound(item.id, item.duration);
      onChange([...effects, { id: item.id + "-" + Date.now(), type: item.id, name: item.name, category: item.category, dataUrl,
        startSeconds: Math.max(0, Number(startAt) || 0), volume: Math.max(0, Math.min(100, Number(volume))) / 100, duration: item.duration }]);
    } catch (e) { setError(e.message || "Could not create this sound."); }
    finally { setBusy(""); }
  }
  function preview(item) {
    setError("");
    const found = effects.find(x => x.id === item.id);
    if (!found) { setError("Add the sound first, then preview it from your sound track."); return; }
    const audio = new Audio(found.dataUrl); audio.volume = found.volume;
    setPreviewing(item.id); audio.onended = () => setPreviewing(""); audio.onerror = () => { setPreviewing(""); setError("Preview could not be played."); };
    audio.play().catch(() => { setPreviewing(""); setError("Tap preview again to play this sound."); });
  }
  return <div className="sound-panel">
    <div className="sound-panel-head"><div><div className="eyebrow"><span/> SOUND DESIGN WORKSPACE</div><h3>Sound effects library</h3><p>Generate cinematic sound effects locally, preview them and layer them into your video. No paid API or sound credits are used.</p></div><AudioLines size={24}/></div>
    <div className="sound-controls"><label>START AT (SECONDS)<input type="number" min="0" step="0.5" value={startAt} onChange={e=>setStartAt(e.target.value)}/></label><label>EFFECT VOLUME · {volume}%<input type="range" min="0" max="100" value={volume} onChange={e=>setVolume(e.target.value)}/></label></div>
    <div className="sound-library-grid">{SOUND_TYPES.map(item => { const Icon=item.icon; const existing=effects.find(x=>x.type===item.id); return <article className="sound-item" key={item.id}><div className="sound-item-icon"><Icon size={19}/></div><div className="sound-item-copy"><strong>{item.name}</strong><span>{item.category} · {item.duration}s</span><p>{item.detail}</p></div><button type="button" className="secondary-btn" disabled={!!busy} onClick={()=>add(item)}>{busy===item.id?<span className="spin">◌</span>:<Plus size={14}/>} Add</button>{existing && <button type="button" className="sound-preview-btn" onClick={()=>preview(existing)}>{previewing===existing.id?<Pause size={14}/>:<Play size={14}/>} Preview</button>}</article>; })}</div>
    {effects.length>0 && <div className="sound-track"><div className="sound-track-title"><strong>Added to this video</strong><span>{effects.length} effects</span></div>{effects.map(effect=><div className="sound-track-row" key={effect.id}><div><strong>{effect.name}</strong><span>Starts at {effect.startSeconds}s · Volume {Math.round(effect.volume*100)}%</span></div><button type="button" className="icon-btn" onClick={()=>{const a=new Audio(effect.dataUrl);a.volume=effect.volume;setPreviewing(effect.id);a.onended=()=>setPreviewing("");a.play().catch(()=>setError("Preview could not be played."));}} aria-label="Preview sound"><Play size={15}/></button><button type="button" className="icon-btn" onClick={()=>onChange(effects.filter(x=>x.id!==effect.id))} aria-label="Remove sound"><Trash2 size={15}/></button></div>)}</div>}
    {error && <div className="notice">{error}</div>}
  </div>;
}
