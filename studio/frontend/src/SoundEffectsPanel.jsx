import { useState } from "react";
import { AudioLines, Play, Pause, Plus, Trash2, Droplets, CloudRain, Waves, Wind, Bell, Shell } from "lucide-react";

// Real field recordings hosted by Wikimedia Commons. Each source is freely licensed;
// attribution/source links are shown in the UI and kept with the saved track.
const SOUND_TYPES = [
  { id:"conch", name:"Shankh / Conch", category:"Devotional", detail:"Real conch-shell recording", duration:6.5, icon:Shell,
    url:"https://commons.wikimedia.org/wiki/Special:FilePath/Conch_shell.ogg", source:"David Bolton · CC BY 2.5 / CC BY-SA 3.0", credit:"https://commons.wikimedia.org/wiki/File:Conch_shell.ogg" },
  { id:"bells", name:"Temple bell ambience", category:"Devotional", detail:"Recorded bells with natural resonance", duration:48, icon:Bell,
    url:"https://commons.wikimedia.org/wiki/Special:FilePath/Churchbells.ogg", source:"Natalie · Public domain (PDSounds)", credit:"https://commons.wikimedia.org/wiki/File:Churchbells.ogg" },
  { id:"rain", name:"Rainfall ambience", category:"Nature", detail:"Natural rain recording", duration:10, icon:CloudRain,
    url:"https://commons.wikimedia.org/wiki/Special:FilePath/Rain.ogg", source:"Jidane · Public domain", credit:"https://commons.wikimedia.org/wiki/File:Rain.ogg" },
  { id:"water", name:"Flowing river water", category:"Nature", detail:"Real flowing-water field recording", duration:19, icon:Waves,
    url:"https://commons.wikimedia.org/wiki/Special:FilePath/Flowing-water-100019.ogg", source:"Fg2 · Public domain", credit:"https://commons.wikimedia.org/wiki/File:Flowing-water-100019.ogg" },
  { id:"wind", name:"Howling wind", category:"Atmosphere", detail:"Natural wind ambience, CC0", duration:40, icon:Wind,
    url:"https://commons.wikimedia.org/wiki/Special:FilePath/Howling_wind.ogg", source:"Tvabutzku1234 · CC0 1.0", credit:"https://commons.wikimedia.org/wiki/File:Howling_wind.ogg" },
  { id:"droplets", name:"Water drops", category:"Nature", detail:"Real water-droplet recording", duration:13, icon:Droplets,
    url:"https://commons.wikimedia.org/wiki/Special:FilePath/Water_sound_02.ogg", source:"Anasskoko · CC BY-SA 4.0", credit:"https://commons.wikimedia.org/wiki/File:Water_sound_02.ogg" }
];

function toDataUrl(buffer, mime) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i=0;i<bytes.length;i+=0x8000) binary += String.fromCharCode(...bytes.subarray(i,i+0x8000));
  return "data:"+(mime || "audio/ogg")+";base64,"+btoa(binary);
}

export default function SoundEffectsPanel({ effects=[], onChange }) {
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const [previewing,setPreviewing]=useState("");
  const [startAt,setStartAt]=useState("0");
  const [volume,setVolume]=useState("70");
  const [players,setPlayers]=useState({});

  async function add(item) {
    setBusy(item.id); setError("");
    try {
      const response=await fetch(item.url,{mode:"cors",cache:"force-cache"});
      if(!response.ok) throw new Error("Audio source could not be reached. Please retry.");
      const blob=await response.blob();
      if(!blob.size) throw new Error("The audio file was empty.");
      const dataUrl=toDataUrl(await blob.arrayBuffer(),blob.type || "audio/ogg");
      const audio=new Audio(dataUrl);
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error("Audio file took too long to load.")),12000);
        audio.onloadedmetadata=()=>{clearTimeout(timer);resolve();};
        audio.onerror=()=>{clearTimeout(timer);reject(new Error("This recording could not be decoded by your browser."));};
      });
      const effect={id:item.id+"-"+Date.now(),type:item.id,name:item.name,category:item.category,dataUrl,
        startSeconds:Math.max(0,Number(startAt)||0),volume:Math.max(0,Math.min(100,Number(volume)))/100,
        duration:Number.isFinite(audio.duration)?audio.duration:item.duration,source:item.source,credit:item.credit};
      onChange([...effects,effect]);
    } catch(e) {
      setError((e.message||"Could not load this recording.")+" Check your connection and try again.");
    } finally {setBusy("");}
  }

  function play(effect) {
    setError("");
    try {
      const old=players[effect.id]; if(old){old.pause();old.currentTime=0;}
      const audio=new Audio(effect.dataUrl); audio.volume=Math.max(0,Math.min(1,Number(effect.volume)||0));
      audio.onended=()=>{setPreviewing("");setPlayers(p=>{const n={...p};delete n[effect.id];return n;});};
      audio.onerror=()=>{setPreviewing("");setError("Preview playback failed.");};
      audio.play().then(()=>{setPreviewing(effect.id);setPlayers(p=>({...p,[effect.id]:audio}));}).catch(()=>setError("Tap Preview again to play this recording."));
    } catch {setError("Preview playback failed.");}
  }

  function remove(id){const a=players[id];if(a){a.pause();}setPlayers(p=>{const n={...p};delete n[id];return n;});if(previewing===id)setPreviewing("");onChange(effects.filter(x=>x.id!==id));}

  return <div className="sound-panel">
    <div className="sound-panel-head"><div><div className="eyebrow"><span/> PROFESSIONAL AUDIO LIBRARY</div><h3>Real sound recordings</h3><p>Field-recorded audio instead of synthetic oscillator effects. Preview each recording, set its timeline position and mix it into your video. Free openly licensed sources; no paid API.</p></div><AudioLines size={24}/></div>
    <div className="sound-controls">
      <label>START AT (SECONDS)<input type="number" min="0" step="0.5" value={startAt} onChange={e=>setStartAt(e.target.value)}/></label>
      <label>TRACK VOLUME · {volume}%<input type="range" min="0" max="100" value={volume} onChange={e=>setVolume(e.target.value)}/></label>
    </div>
    <div className="sound-library-grid">{SOUND_TYPES.map(item=>{const Icon=item.icon;const existing=effects.find(x=>x.type===item.id);return <article className="sound-item" key={item.id}>
      <div className="sound-item-icon"><Icon size={19}/></div><div className="sound-item-copy"><strong>{item.name}</strong><span>{item.category} · recording</span><p>{item.detail}</p><a href={item.credit} target="_blank" rel="noreferrer">Source & licence ↗</a></div>
      <button type="button" className="secondary-btn" disabled={!!busy} onClick={()=>add(item)}>{busy===item.id?"Loading…":<><Plus size={14}/> Add</>}</button>
      {existing&&<button type="button" className="sound-preview-btn" onClick={()=>play(existing)}>{previewing===existing.id?<Pause size={14}/>:<Play size={14}/>} Preview added track</button>}
    </article>;})}</div>
    {effects.length>0&&<div className="sound-track"><div className="sound-track-title"><strong>Timeline · Added to this video</strong><span>{effects.length} tracks</span></div>
      {effects.map(effect=><div className="sound-track-row" key={effect.id}><div><strong>{effect.name}</strong><span>Starts at {effect.startSeconds}s · Volume {Math.round(effect.volume*100)}% · {Math.round(effect.duration||0)}s</span><small>{effect.source}</small></div>
        <button type="button" className="icon-btn" onClick={()=>previewing===effect.id?(players[effect.id]?.pause(),setPreviewing("")):play(effect)} aria-label="Preview sound">{previewing===effect.id?<Pause size={15}/>:<Play size={15}/>}</button>
        <button type="button" className="icon-btn" onClick={()=>remove(effect.id)} aria-label="Remove sound"><Trash2 size={15}/></button></div>)}
    </div>}
    {error&&<div className="notice">{error}</div>}
  </div>;
}
