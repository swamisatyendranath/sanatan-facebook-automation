import { useState } from "react";
import { AudioLines, Play, Pause, Plus, Trash2, CloudRain, Waves, Wind, Bell } from "lucide-react";

// Only sources with an explicit Public Domain or CC0 dedication are included.
// Direct upload.wikimedia.org URLs avoid Special:FilePath redirect/CORS fetch failures.
const SOUND_TYPES = [
  { id:"temple-bells", name:"Bell ambience", category:"Devotional", detail:"Recorded church bells with natural resonance", duration:48, icon:Bell,
    url:"https://upload.wikimedia.org/wikipedia/commons/e/e4/Churchbells.ogg", license:"Public Domain", author:"Natalie", credit:"https://commons.wikimedia.org/wiki/File:Churchbells.ogg" },
  { id:"rain", name:"Rainfall", category:"Nature", detail:"Natural rain field recording", duration:10, icon:CloudRain,
    url:"https://upload.wikimedia.org/wikipedia/commons/3/3d/Rain.ogg", license:"Public Domain", author:"Jidane", credit:"https://commons.wikimedia.org/wiki/File:Rain.ogg" },
  { id:"rain-thunder", name:"Rain and thunder", category:"Atmosphere", detail:"Natural storm ambience", duration:19, icon:CloudRain,
    url:"https://upload.wikimedia.org/wikipedia/commons/4/42/Rain_and_thunder.ogg", license:"Public Domain", author:"Caesar", credit:"https://commons.wikimedia.org/wiki/File:Rain_and_thunder.ogg" },
  { id:"wind-chimes", name:"Wind chimes", category:"Atmosphere", detail:"Recorded resonant chimes", duration:67, icon:Wind,
    url:"https://upload.wikimedia.org/wikipedia/commons/0/0c/Windchime.ogg", license:"Public Domain", author:"Stephan", credit:"https://commons.wikimedia.org/wiki/File:Windchime.ogg" },
  { id:"bell-hit", name:"Single bell strike", category:"Devotional", detail:"Recorded bell impact", duration:4.6, icon:Bell,
    url:"https://upload.wikimedia.org/wikipedia/commons/8/8a/Old_school_bell_4.ogg", license:"Public Domain", author:"Ezwa", credit:"https://commons.wikimedia.org/wiki/File:Old_school_bell_4.ogg" }
];

function toDataUrl(buffer, mime) {
  const bytes = new Uint8Array(buffer); let binary = "";
  for (let i=0;i<bytes.length;i+=0x8000) binary += String.fromCharCode(...bytes.subarray(i,i+0x8000));
  return "data:"+(mime || "audio/ogg")+";base64,"+btoa(binary);
}

export default function SoundEffectsPanel({ effects=[], onChange }) {
  const [busy,setBusy]=useState(""); const [error,setError]=useState("");
  const [previewing,setPreviewing]=useState(""); const [startAt,setStartAt]=useState("0");
  const [volume,setVolume]=useState("70"); const [players,setPlayers]=useState({});

  async function add(item) {
    setBusy(item.id); setError("");
    try {
      const response=await fetch(item.url,{mode:"cors",cache:"force-cache"});
      if(!response.ok) throw new Error("Source server returned HTTP "+response.status+".");
      const blob=await response.blob();
      if(!blob.size) throw new Error("Audio file is empty.");
      const dataUrl=toDataUrl(await blob.arrayBuffer(),blob.type || "audio/ogg");
      const audio=new Audio(dataUrl);
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error("Audio metadata timed out.")),15000);
        audio.onloadedmetadata=()=>{clearTimeout(timer);resolve();};
        audio.onerror=()=>{clearTimeout(timer);reject(new Error("Browser could not decode this recording."));};
      });
      onChange([...effects,{id:item.id+"-"+Date.now(),type:item.id,name:item.name,category:item.category,dataUrl,
        startSeconds:Math.max(0,Number(startAt)||0),volume:Math.max(0,Math.min(100,Number(volume)))/100,
        duration:Number.isFinite(audio.duration)?audio.duration:item.duration,license:item.license,source:item.author,credit:item.credit}]);
    } catch(e) {
      setError("Could not load "+item.name+": "+(e.message||"network error")+". Please retry; this track was not added.");
    } finally {setBusy("");}
  }

  function play(effect) {
    try {
      players[effect.id]?.pause();
      const audio=new Audio(effect.dataUrl); audio.volume=Math.max(0,Math.min(1,Number(effect.volume)||0));
      audio.onended=()=>setPreviewing(""); audio.onerror=()=>{setPreviewing("");setError("Preview playback failed.");};
      audio.play().then(()=>{setPreviewing(effect.id);setPlayers(p=>({...p,[effect.id]:audio}));})
        .catch(()=>setError("Tap Preview again to play this recording."));
    } catch {setError("Preview playback failed.");}
  }
  function remove(id){players[id]?.pause();setPlayers(p=>{const n={...p};delete n[id];return n;});if(previewing===id)setPreviewing("");onChange(effects.filter(x=>x.id!==id));}

  return <div className="sound-panel">
    <div className="sound-panel-head"><div><div className="eyebrow"><span/> RIGHTS-CHECKED AUDIO LIBRARY</div><h3>Public-domain recordings</h3><p>Only recordings with an explicit Public Domain or CC0 dedication are listed. Each track includes its original source and licence record.</p></div><AudioLines size={24}/></div>
    <div className="sound-controls">
      <label>START AT (SECONDS)<input type="number" min="0" step="0.5" value={startAt} onChange={e=>setStartAt(e.target.value)}/></label>
      <label>TRACK VOLUME · {volume}%<input type="range" min="0" max="100" value={volume} onChange={e=>setVolume(e.target.value)}/></label>
    </div>
    <div className="sound-library-grid">{SOUND_TYPES.map(item=>{const Icon=item.icon;return <article className="sound-item" key={item.id}>
      <div className="sound-item-icon"><Icon size={19}/></div><div className="sound-item-copy"><strong>{item.name}</strong><span>{item.category} · {item.duration}s source</span><p>{item.detail}</p><small>{item.license} · {item.author}</small><a href={item.credit} target="_blank" rel="noreferrer">Verify source & licence ↗</a></div>
      <button type="button" className="secondary-btn" disabled={!!busy} onClick={()=>add(item)}>{busy===item.id?"Loading…":<><Plus size={14}/> Add</>}</button>
    </article>;})}</div>
    {effects.length>0&&<div className="sound-track"><div className="sound-track-title"><strong>Timeline · Added to this video</strong><span>{effects.length} tracks</span></div>
      {effects.map(effect=><div className="sound-track-row" key={effect.id}><div><strong>{effect.name}</strong><span>Starts at {effect.startSeconds}s · Volume {Math.round(effect.volume*100)}% · {Math.round(effect.duration||0)}s</span><small>{effect.license||"Licence not recorded"} · {effect.source||"Source unknown"}</small></div>
        <button type="button" className="icon-btn" onClick={()=>previewing===effect.id?(players[effect.id]?.pause(),setPreviewing("")):play(effect)} aria-label="Preview sound">{previewing===effect.id?<Pause size={15}/>:<Play size={15}/>}</button>
        <button type="button" className="icon-btn" onClick={()=>remove(effect.id)} aria-label="Remove sound"><Trash2 size={15}/></button></div>)}
    </div>}
    {error&&<div className="notice">{error}</div>}
    <p className="sound-rights-note">Copyright note: Public Domain / CC0 substantially reduces copyright risk, but no library can guarantee that YouTube or Meta will never issue an automated claim. Keep the source links and licence records with your production.</p>
  </div>;
}
