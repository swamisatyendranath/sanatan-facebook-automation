import { useEffect, useRef, useState } from "react";
import { AudioLines, Play, Pause, Plus, RotateCcw, Trash2, Download, Search, LoaderCircle, Volume2, ExternalLink, X } from "lucide-react";
import { buildDescriptiveFileName, exportMediaFile, unicodeSafeSlug } from "./studioApi.js";

const CATEGORIES = [
  { id:"all", label:"All sounds", query:"bell", terms:["bell","footsteps","rain","coins","fan","laughter"] },
  { id:"human", label:"Human & body", query:"footsteps", terms:["footsteps","running","coughing","laughter","crying","scream","shushing"] },
  { id:"objects", label:"Objects & actions", query:"coins", terms:["mouse click","coins","coin drop","glass impact","door","slipping"] },
  { id:"devotional", label:"Devotional", query:"temple bell", terms:["temple bell","prayer bell","conch shell","singing bowl"] },
  { id:"machines", label:"Machines", query:"electric fan", terms:["electric fan","motor","engine","machine","clock ticking"] },
  { id:"animals", label:"Animals & birds", query:"birds", terms:["birds singing","birdsong","crow cawing","eagle call","owl hooting","dog barking","cat meowing","horse neighing","cow mooing","lion roar","wolf howling","monkey calls","frog croaking","elephant trumpet"] },
  { id:"storm", label:"Storm & weather", query:"thunderstorm", terms:["thunderstorm","thunder rumble","lightning thunder","heavy rain","strong wind","hurricane wind","rain on roof","hailstorm","wind howling"] },
  { id:"nature", label:"Nature & ambience", query:"rain", terms:["rain","wind","river","birds","thunder","forest","ocean waves","waterfall"] },
  { id:"baby", label:"Baby & family", query:"baby crying", terms:["baby crying","baby laughing","baby babbling","drinking"] },
  { id:"horror", label:"Horror & cinematic", query:"horror", terms:["horror ambience","scary scream","ghostly whisper","monster growl","creepy footsteps","haunted house","dark drone","suspense riser","heartbeat","metal door creak","eerie wind","jumpscare sting","demonic laugh"] }
];
const QUICK_SEARCHES = [
  "walking footsteps", "mouse click", "temple bell", "horror scream",
  "electric fan", "motor running", "slipping and falling", "sip drinking",
  "coins jingling", "coin dropping", "running footsteps", "coughing",
  "human laughter", "shushing sound", "person crying", "baby crying",
  "baby laughing", "baby bottle drinking", "birds singing", "crow cawing",
  "owl hooting", "dog barking", "cat meowing", "horse neighing",
  "lion roar", "wolf howling", "frog croaking", "thunderstorm",
  "thunder rumble", "lightning thunder", "heavy rain", "strong wind",
  "horror ambience", "ghostly whisper", "monster growl", "creepy footsteps",
  "haunted house", "eerie wind", "demonic laugh"
];
const LICENSE_LABEL = { cc0:"CC0", pdm:"Public Domain", by:"CC BY", "by-sa":"CC BY-SA", "sampling+":"CC Sampling+" };
const API = "https://api.openverse.org/v1/audio/";

function toDataUrl(buffer, mime) {
  const bytes = new Uint8Array(buffer); let binary = "";
  for (let i=0;i<bytes.length;i+=0x8000) binary += String.fromCharCode(...bytes.subarray(i,i+0x8000));
  return "data:"+(mime || "audio/mpeg")+";base64,"+btoa(binary);
}
function safeName(value) {
  return unicodeSafeSlug(value, "sound-effect");
}
function audioBufferToWav(audioBuffer) {
  const channels=audioBuffer.numberOfChannels, frames=audioBuffer.length, bytesPerSample=2;
  const dataSize=frames*channels*bytesPerSample, buffer=new ArrayBuffer(44+dataSize), view=new DataView(buffer);
  const write=(offset,value)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));};
  write(0,"RIFF");view.setUint32(4,36+dataSize,true);write(8,"WAVE");write(12,"fmt ");
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,channels,true);
  view.setUint32(24,audioBuffer.sampleRate,true);view.setUint32(28,audioBuffer.sampleRate*channels*2,true);
  view.setUint16(32,channels*2,true);view.setUint16(34,16,true);write(36,"data");view.setUint32(40,dataSize,true);
  const channelData=Array.from({length:channels},(_,i)=>audioBuffer.getChannelData(i));let offset=44;
  for(let i=0;i<frames;i++)for(let c=0;c<channels;c++){const v=Math.max(-1,Math.min(1,channelData[c][i]));view.setInt16(offset,v<0?v*32768:v*32767,true);offset+=2;}
  return new Blob([buffer],{type:"audio/wav"});
}
async function convertBlobToWav(blob) {
  const Ctx=window.AudioContext||window.webkitAudioContext;
  if(!Ctx)throw new Error("WAV conversion is not supported in this browser.");
  const ctx=new Ctx();
  try{return audioBufferToWav(await ctx.decodeAudioData(await blob.arrayBuffer()));}
  finally{await ctx.close();}
}
async function saveBlob(blob,filename) {
  await exportMediaFile({ blob, fileName: filename, title: filename });
}
function durationLabel(ms) {
  const sec=Math.max(0,Math.round((Number(ms)||0)/1000));
  return sec>=60?Math.floor(sec/60)+"m "+sec%60+"s":sec+"s";
}

export default function SoundEffectsPanel({ effects=[], onChange }) {
  const [category,setCategory]=useState("all");
  const [query,setQuery]=useState("");
  const [results,setResults]=useState([]);
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [previewing,setPreviewing]=useState("");
  const [previewPaused,setPreviewPaused]=useState(false);
  const [startAt,setStartAt]=useState("0");
  const [volume,setVolume]=useState("70");
  const playerRef=useRef(null);
  const previewIdRef=useRef("");

  async function searchSounds(term, presetTerms=[]) {
    const clean=String(term||"").trim();
    if(!clean){setError("Search for a sound first.");return;}
    setLoading(true);setError("");setNotice("");setResults([]);
    try {
      const terms=[...new Set([clean,...presetTerms].map(x=>String(x||"").trim()).filter(Boolean))];
      const collected=[];
      for(const q of terms){
        // Start with the API's commercial-use filter only. Combining category and
        // explicit licence filters can over-restrict Openverse's indexed sound effects.
        const params=new URLSearchParams({q,license_type:"commercial",page_size:"12",filter_dead:"true"});
        const response=await fetch(API+"?"+params.toString(),{headers:{Accept:"application/json"}});
        if(!response.ok) {
          if(response.status===429) { await new Promise(resolve=>setTimeout(resolve,1200)); continue; }
          throw new Error("Open sound library returned HTTP "+response.status+".");
        }
        const data=await response.json().catch(()=>({}));
        collected.push(...(data.results||[]).filter(x=>
          x.url && x.foreign_landing_url &&
          (LICENSE_LABEL[x.license] || x.license==="sampling+") &&
          (!x.category || x.category==="sound_effect")
        ));
        if(collected.length>=24)break;
      }
      const rows=[...new Map(collected.map(x=>[x.id,x])).values()].slice(0,24);
      setResults(rows);
      if(!rows.length)setNotice("The source returned no usable recordings for these terms. Try another category or keyword.");
      else if(terms.length>1)setNotice("Loaded recordings from this category. Preview each one and check its creator and licence before use.");
    } catch(e){setError(e.message||"Could not reach the open sound library.");}
    finally{setLoading(false);}
  }
  useEffect(()=>{searchSounds("temple bell",["bell","conch shell","prayer bell"]);return()=>{if(playerRef.current){playerRef.current.pause();playerRef.current.src="";}};},[]);

  function stopPreview(){
    const audio=playerRef.current;
    if(audio){audio.onpause=null;audio.pause();audio.removeAttribute("src");audio.load();}
    playerRef.current=null;
    previewIdRef.current="";
    setPreviewing("");
    setPreviewPaused(false);
  }
  async function preview(item){
    const audio=playerRef.current;
    // Toggle the currently selected recording using React's active-item state.
    if(previewing===item.id && audio){
      if(audio.paused){
        try{await audio.play();setPreviewPaused(false);}
        catch{setError("Tap Resume again to continue this recording.");}
      }else{
        audio.pause();
        setPreviewPaused(true);
      }
      return;
    }
    stopPreview();
    const nextAudio=new Audio();
    nextAudio.preload="auto";
    nextAudio.src=item.url;
    nextAudio.volume=Math.max(0,Math.min(100,Number(volume)||0))/100;
    playerRef.current=nextAudio;
    previewIdRef.current=item.id;
    nextAudio.onloadedmetadata=()=>{
      nextAudio.currentTime=Math.max(0,Math.min(Number(startAt)||0,Math.max(0,nextAudio.duration-0.1)));
    };
    nextAudio.onplay=()=>{setPreviewing(item.id);setPreviewPaused(false);};
    nextAudio.onpause=()=>{if(playerRef.current===nextAudio && !nextAudio.ended)setPreviewPaused(true);};
    nextAudio.onended=()=>{if(playerRef.current===nextAudio){playerRef.current=null;previewIdRef.current="";setPreviewing("");setPreviewPaused(false);}};
    nextAudio.onerror=()=>{if(playerRef.current===nextAudio){setError("This source could not be previewed. Try another recording.");playerRef.current=null;previewIdRef.current="";setPreviewing("");setPreviewPaused(false);}};
    try{await nextAudio.play();setPreviewing(item.id);setPreviewPaused(false);}
    catch{setError("Tap Preview again to play this recording.");}
  }

  async function fetchAudio(item){
    const response=await fetch(item.url,{mode:"cors"});
    if(!response.ok)throw new Error("Audio download returned HTTP "+response.status+".");
    const blob=await response.blob();if(!blob.size)throw new Error("The source audio file is empty.");
    return blob;
  }
  async function add(item){
    setBusy("add:"+item.id);setError("");setNotice("");
    try{
      const blob=await fetchAudio(item);
      const dataUrl=toDataUrl(await blob.arrayBuffer(),blob.type||"audio/mpeg");
      const audio=new Audio(dataUrl);
      await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error("Audio metadata timed out.")),15000);audio.onloadedmetadata=()=>{clearTimeout(timer);resolve();};audio.onerror=()=>{clearTimeout(timer);reject(new Error("Browser could not decode this recording."));};});
      onChange([...effects,{id:"openverse-"+item.id+"-"+Date.now(),type:"openverse-"+item.id,name:item.title||"Sound effect",category:item.category||"Sound effect",dataUrl,startSeconds:Math.max(0,Number(startAt)||0),volume:Math.max(0,Math.min(100,Number(volume)||0))/100,duration:Number.isFinite(audio.duration)?audio.duration:(Number(item.duration)||0)/1000,license:LICENSE_LABEL[item.license]||item.license,source:item.creator||item.provider||"Openverse creator",credit:item.foreign_landing_url,licenseUrl:item.license_url,attribution:item.attribution}]);
      setNotice("Added “"+(item.title||"sound effect")+"” to this project's sound timeline.");
    }catch(e){setError("Could not add "+(item.title||"this sound")+": "+(e.message||"network error"));}
    finally{setBusy("");}
  }
  async function download(item,format="mp3"){
    setBusy("download:"+item.id+":"+format);setError("");setNotice("");
    try{
      const sourceBlob=await fetchAudio(item);let outputBlob=sourceBlob;let extension="mp3";
      if(format==="wav"){setNotice("Converting to WAV…");outputBlob=await convertBlobToWav(sourceBlob);extension="wav";}
      else {
        const declared=String(item.filetype||"").toLowerCase(),mime=String(sourceBlob.type||"").toLowerCase();
        if(!(declared==="mp3"||mime.includes("mpeg")||mime.includes("mp3")))throw new Error("This recording is not MP3. WAV format is available for this source; MP3 encoding is not supported for non-MP3 originals yet.");
      }
      await saveBlob(
        outputBlob,
        buildDescriptiveFileName({
          prefix: "SanatanSFX",
          title: item.title || "SoundEffect",
          fallback: "SFX",
          ext: extension,
        })
      );
      setNotice(format.toUpperCase()+" download started: "+(item.title||"sound effect"));
    }catch(e){setError("Could not create "+format.toUpperCase()+" file: "+(e.message||"download failed"));}
    finally{setBusy("");}
  }
  function remove(id){onChange(effects.filter(x=>x.id!==id));}

  const activeCategory=CATEGORIES.find(c=>c.id===category)||CATEGORIES[0];
  return <div className="sound-panel">
    <div className="sound-panel-head"><div><div className="eyebrow"><span/> OPEN-LICENSED REAL-WORLD RECORDINGS</div><h3>Sound effects library</h3><p>Search authentic field recordings and Foley sounds from Openverse. Commercial-use licences only; check each creator's licence and attribution before publishing.</p></div><AudioLines size={25}/></div>
    <div className="sound-search-row">
      <Search size={17}/>
      <input value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>e.key==="Enter"&&searchSounds(query||activeCategory.query, query.trim() ? [] : activeCategory.terms)} placeholder="Search footsteps, temple bell, baby crying, coins…"/>
      <button type="button" className="song-clear-btn" disabled={!query.trim()} onClick={()=>{setQuery("");setError("");}} title="Clear search"><X size={12}/> Clear</button>
      <button type="button" className="song-clear-btn" onClick={()=>{setQuery("");setStartAt("0");setVolume("70");setError("");setNotice("");}} title="Reset search and audio controls"><RotateCcw size={12}/> Reset</button>
      <button className="secondary-btn" type="button" onClick={()=>searchSounds(query||activeCategory.query, query.trim() ? [] : activeCategory.terms)} disabled={loading}>{loading?<LoaderCircle className="spin" size={14}/>:<Search size={14}/>} Search</button>
    </div>
    <div className="sound-category-tabs">{CATEGORIES.map(c=><button key={c.id} type="button" className={category===c.id?"active":""} onClick={()=>{setCategory(c.id);setQuery(c.query);searchSounds(c.query,c.terms);}}>{c.label}</button>)}</div>
    <div className="sound-quick-searches"><span>QUICK SEARCH</span>{QUICK_SEARCHES.map(term=><button key={term} type="button" onClick={()=>{setQuery(term);searchSounds(term);}}>{term}</button>)}</div>
    <div className="sound-controls">
      <label>PREVIEW START · {startAt}s<input type="number" min="0" step="0.5" value={startAt} onChange={e=>setStartAt(e.target.value)}/></label>
      <label>PREVIEW VOLUME · {volume}%<input type="range" min="0" max="100" value={volume} onChange={e=>{setVolume(e.target.value);if(playerRef.current)playerRef.current.volume=Number(e.target.value)/100;}}/></label>
    </div>
    <div className="sound-results-heading"><strong>{loading?"Searching recordings…":results.length+" recordings found"}</strong><span>CC0 · Public Domain · CC BY · CC BY-SA</span></div>
    {loading&&<div className="sound-loading"><LoaderCircle className="spin" size={20}/> Finding real recordings…</div>}
    {!loading&&<div className="sound-library-grid">{results.map(item=><article className="sound-item" key={item.id}>
      <div className="sound-item-icon"><AudioLines size={18}/></div>
      <div className="sound-item-copy"><strong>{item.title||"Untitled recording"}</strong><span>{item.provider||item.source||"Openverse"} · {durationLabel(item.duration)}</span><p>{item.creator||"Creator not listed"} · {String(item.license||"").toUpperCase()} {item.license_version||""}</p><small>{item.attribution||("By "+(item.creator||"unknown creator"))}</small><a href={item.foreign_landing_url} target="_blank" rel="noreferrer">Open source & licence <ExternalLink size={10}/></a></div>
      <div className="sound-item-actions"><button type="button" className="sound-action-btn" onClick={()=>preview(item)}>{previewing===item.id?(previewPaused?<Play size={14}/>:<Pause size={14}/>):<Play size={14}/>} {previewing===item.id?(previewPaused?"Resume":"Pause"):"Preview"}</button><button type="button" className="sound-action-btn" disabled={!!busy} onClick={()=>add(item)}>{busy==="add:"+item.id?<LoaderCircle className="spin" size={14}/>:<Plus size={14}/>} Add</button><button type="button" className="sound-action-btn download" disabled={!!busy} onClick={()=>download(item,"mp3")}>{busy==="download:"+item.id+":mp3"?<LoaderCircle className="spin" size={14}/>:<Download size={14}/>} MP3</button><button type="button" className="sound-action-btn download" disabled={!!busy} onClick={()=>download(item,"wav")}>{busy==="download:"+item.id+":wav"?<LoaderCircle className="spin" size={14}/>:<Download size={14}/>} WAV</button></div>
    </article>)}</div>}
    {notice&&<div className="sound-success">{notice}</div>}{error&&<div className="notice">{error}</div>}
    {effects.length>0&&<div className="sound-track"><div className="sound-track-title"><strong>Timeline · Added to this video</strong><span>{effects.length} tracks</span></div>
      {effects.map(effect=><div className="sound-track-row" key={effect.id}><div><strong>{effect.name}</strong><span>Starts at {effect.startSeconds}s · Volume {Math.round(effect.volume*100)}% · {Math.round(effect.duration||0)}s</span><small>{effect.license||"Licence not recorded"} · {effect.source||"Source unknown"}</small>{effect.credit&&<a href={effect.credit} target="_blank" rel="noreferrer">Source & licence</a>}</div>
        <button type="button" className="icon-btn" onClick={()=>remove(effect.id)} aria-label="Remove sound"><Trash2 size={15}/></button></div>)}
    </div>}
    <p className="sound-rights-note">Authenticity note: These are recordings uploaded by contributors, not generated placeholders. Openverse indexes open licences but does not independently guarantee every uploader's rights claim. Keep the source, creator and licence details with your production. CC BY and CC BY-SA require attribution; check the linked licence before commercial publishing.</p>
  </div>;
}
